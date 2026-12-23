import {
  type App,
  Component,
  ConfirmationModal,
  debounce,
  Menu,
  Notice,
  type Plugin,
  setIcon,
  TFile,
} from "obsidian";
import { type AtpClient, SessionExpiredError, XrpcError } from "../atproto/client";
import type { SyncOutcome } from "../autoSync";
import type { SyncPorts, SyncReason } from "../engine/engine";
import { type Draft, embedName, isPicture, type Page, Pages } from "../remote/pages";
import type { PdsSyncSettings } from "../settings";
import { errorMessage } from "../util/errors";
import type { ObsidianVault } from "../vault/obsidian";

const REFRESH_AFTER = 5 * 60_000;

export interface PublishingHost extends Plugin {
  settings: PdsSyncSettings;
  client: AtpClient;
  readonly connectedSpace: string;
  readonly syncPorts: SyncPorts | null;
  addSyncStep(step: () => Promise<void>): () => void;
  runSync(reason: SyncReason, quiet?: boolean): Promise<SyncOutcome>;
}

/**
 * Publishing one note: a copy of it as it is now goes where everyone on the server can read it, and
 * changes only when it is published again. Nothing publishes by itself.
 */
export class Publishing extends Component {
  private published = new Map<string, Page>();
  private readonly paths = new Map<string, string>();
  /** Notes renamed since the last sync, which may yet find that they are other files than they were. */
  private readonly moved = new Set<string>();
  private readAt = 0;
  private account: string | null = null;
  private busy = false;
  private bar!: HTMLElement;
  private readonly showSoon = debounce(() => void this.show(), 400, true);

  constructor(
    private readonly host: PublishingHost,
    private readonly vault: ObsidianVault,
  ) {
    super();
  }

  onload(): void {
    const { host } = this;
    const { workspace, vault } = host.app;
    this.bar = host.addStatusBarItem();
    this.bar.addClass("mod-clickable");
    this.bar.hide();
    this.registerDomEvent(this.bar, "click", (evt) => {
      const file = this.note(workspace.getActiveFile());
      if (!file) return;
      const menu = new Menu();
      this.offer(menu, file);
      menu.showAtMouseEvent(evt);
    });
    this.register(
      host.addSyncStep(() => {
        this.moved.clear();
        return this.refresh();
      }),
    );
    this.register(host.client.onStateChange(() => void this.refresh(true)));
    this.registerEvent(
      workspace.on("file-menu", (menu, file) => {
        const note = file instanceof TFile ? this.note(file) : null;
        if (note) this.offer(menu, note);
      }),
    );
    this.registerEvent(workspace.on("file-open", () => void this.show()));
    this.registerEvent(
      vault.on("modify", (file) => {
        if (file === workspace.getActiveFile()) this.showSoon();
      }),
    );
    this.registerEvent(
      vault.on("delete", (file) => {
        if (file instanceof TFile) this.noteGone(file);
        this.paths.delete(file.path);
      }),
    );
    this.registerEvent(
      vault.on("rename", (file, before) => {
        const rkey = this.paths.get(before);
        if (rkey === undefined) return;
        this.paths.delete(before);
        this.paths.set(file.path, rkey);
        this.moved.add(file.path);
        this.showSoon();
      }),
    );
    this.command(
      "publish-note",
      "Publish this note",
      () => true,
      (file) => this.publish(file),
    );
    this.command(
      "copy-page-link",
      "Copy the link to this note's page",
      (file) => !!this.pageOf(file),
      (file) => this.copyLink(file),
    );
    this.command(
      "unpublish-note",
      "Unpublish this note",
      (file) => !!this.pageOf(file),
      (file) => this.unpublish(file),
    );
    workspace.onLayoutReady(() => void this.refresh(true));
  }

  private command(
    id: string,
    name: string,
    fits: (file: TFile) => boolean,
    run: (file: TFile) => Promise<void>,
  ): void {
    this.host.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        const file = this.note(this.host.app.workspace.getActiveFile());
        if (!file || !fits(file)) return false;
        if (!checking) void run(file);
        return true;
      },
    });
  }

  private get pages(): Pages | null {
    const { client, connectedSpace } = this.host;
    return client.page && client.isLoggedIn && connectedSpace
      ? new Pages(client, client.page)
      : null;
  }

  /** The file, if it is a note of this vault's that could be published. */
  private note(file: TFile | null): TFile | null {
    return file?.extension === "md" && this.pages && this.vault.syncs(file.path) ? file : null;
  }

  private pageOf(file: TFile): Page | undefined {
    const rkey = this.paths.get(file.path);
    return rkey === undefined ? undefined : this.published.get(rkey);
  }

  private async refresh(now = false): Promise<void> {
    const { pages, host } = this;
    if (host.client.did !== this.account) {
      this.account = host.client.did;
      this.published = new Map();
      now = true;
    }
    await this.readPaths();
    if (pages && (now || Date.now() - this.readAt > REFRESH_AFTER)) {
      this.readAt = Date.now();
      try {
        this.published = await pages.list();
      } catch (err) {
        // Syncing is what matters here: what is published is read again later.
        this.readAt = 0;
        if (!(err instanceof SessionExpiredError))
          console.warn("[pds-sync] couldn't read what is published:", err);
      }
    }
    await this.show();
  }

  private async readPaths(): Promise<void> {
    const entries = (await this.host.syncPorts?.index.entries()) ?? [];
    this.paths.clear();
    for (const { rkey, path, deleted } of entries) if (path && !deleted) this.paths.set(path, rkey);
  }

  /** The status bar says so while a published note is open, and whether it has changed since. */
  private async show(): Promise<void> {
    const file = this.note(this.host.app.workspace.getActiveFile());
    const page = file && this.pageOf(file);
    if (!file || !page) return this.bar.hide();
    const changed =
      (await this.host.app.vault.cachedRead(file)) !== page.text || file.basename !== page.name;
    if (this.host.app.workspace.getActiveFile() !== file) return;
    this.bar.empty();
    setIcon(this.bar.createSpan(), "globe");
    this.bar.createSpan({ text: changed ? "\u00A0Published, changed since" : "\u00A0Published" });
    this.bar.setAttribute(
      "aria-label",
      changed
        ? "Readers see this note as it was when you published it"
        : `Everyone on ${this.serverName} can read this note`,
    );
    this.bar.show();
  }

  /** Deleting a note leaves its page up: whoever deletes it is told so, and can take it down there. */
  private noteGone(file: TFile): void {
    const page = this.pageOf(file);
    if (!page) return;
    const notice = new Notice(
      `${file.basename} was deleted here and is still published. Select this to unpublish it.`,
      20_000,
    );
    notice.messageEl.addEventListener("click", () => {
      void this.doing("Couldn't unpublish", async (pages) => {
        await pages.unpublish(page.rkey);
        this.published.delete(page.rkey);
        new Notice(`Unpublished ${file.basename}.`);
      });
    });
  }

  private get serverName(): string {
    return this.host.settings.server?.name ?? "your server";
  }

  private offer(menu: Menu, file: TFile): void {
    const item = (title: string, icon: string, run: () => Promise<void>) =>
      menu.addItem((i) =>
        i
          .setTitle(title)
          .setIcon(icon)
          .onClick(() => void run()),
      );
    if (!this.pageOf(file)) {
      item("Publish…", "globe", () => this.publish(file));
      return;
    }
    item("Publish changes", "globe", () => this.publish(file));
    item("Copy link to page", "link", () => this.copyLink(file));
    item("Unpublish", "eye-off", () => this.unpublish(file));
  }

  private async publish(file: TFile): Promise<void> {
    if (this.pageOf(file)) return this.send(file);
    const pictures = this.pictures(file).size;
    confirmPublish(this.host.app, file.basename, this.serverName, pictures, () => this.send(file));
  }

  private async send(file: TFile): Promise<void> {
    await this.doing("Publishing failed", async (pages) => {
      const rkey = await this.keyOf(file);
      const draft = await this.draft(file);
      const before = this.published.get(rkey);
      this.published.set(rkey, await pages.publish(rkey, draft));
      const done = `${before ? "Published the changes to" : "Published"} ${file.basename}.`;
      await navigator.clipboard.writeText(pages.link(rkey)).then(
        () => new Notice(`${done} The link is copied.`),
        () => new Notice(done),
      );
    });
  }

  private async unpublish(file: TFile): Promise<void> {
    await this.doing("Couldn't unpublish", async (pages) => {
      const rkey = await this.keyOf(file);
      await pages.unpublish(rkey);
      this.published.delete(rkey);
      new Notice(`Unpublished ${file.basename}. The note itself is unchanged.`);
    });
  }

  private async copyLink(file: TFile): Promise<void> {
    await this.doing("Couldn't copy the link", async (pages) => {
      await navigator.clipboard.writeText(pages.link(await this.keyOf(file)));
      new Notice("Link copied.");
    });
  }

  private async doing(failed: string, run: (pages: Pages) => Promise<void>): Promise<void> {
    const { pages } = this;
    if (!pages || this.busy) return;
    this.busy = true;
    try {
      await run(pages);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      console.error(`[pds-sync] ${failed}:`, err);
      const unasked = err instanceof XrpcError && err.code === "ScopeMissingError";
      new Notice(
        unasked
          ? "Your sign-in is from before notes could be published. Sign out and in again in Settings → PDS Sync."
          : `${failed}: ${errorMessage(err)}`,
        10_000,
      );
    } finally {
      this.busy = false;
      await this.show();
    }
  }

  /** The note's key in the vault, which its page has too. A note that hasn't synced has none yet. */
  private async keyOf(file: TFile): Promise<string> {
    const { path } = file;
    if (!this.paths.has(path) || this.moved.has(path)) {
      await this.host.runSync("manual", true);
      await this.readPaths();
    }
    const rkey = this.paths.get(path);
    if (rkey === undefined) throw new Error("this note hasn't synced yet.");
    return rkey;
  }

  private async draft(file: TFile): Promise<Draft> {
    const pictures: Draft["pictures"] = [];
    for (const [name, picture] of this.pictures(file))
      pictures.push({ name, data: await this.vault.read(picture.path) });
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await this.vault.read(file.path),
    );
    return { name: file.basename, text, pictures };
  }

  /** The pictures the note shows, by what it calls them. */
  private pictures(file: TFile): Map<string, TFile> {
    const { metadataCache } = this.host.app;
    const found = new Map<string, TFile>();
    for (const { link, original } of metadataCache.getFileCache(file)?.embeds ?? []) {
      const name = embedName(link, original);
      const picture = metadataCache.getFirstLinkpathDest(name, file.path);
      if (picture && isPicture(picture.path)) found.set(name, picture);
    }
    return found;
  }
}

function confirmPublish(
  app: App,
  name: string,
  server: string,
  pictures: number,
  agreed: () => Promise<void>,
): void {
  const withPictures =
    pictures > 0 ? ` and see the ${pictures === 1 ? "picture" : `${pictures} pictures`} in it` : "";
  new ConfirmationModal(app)
    .setTitle(`Publish ${name}?`)
    .setContent(
      `Everyone on ${server} will be able to read all of this note${withPictures}. Its properties and comments go along. The rest of your vault stays private. Readers see the note as it is now, until you publish it again.`,
    )
    .addButton((b) => b.setButtonText("Publish").setCta().onClick(agreed))
    .addCancelButton()
    .open();
}
