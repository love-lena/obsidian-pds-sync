import { type AtpClient, type BlobRef, XrpcError } from "../atproto/client";
import type { PageType } from "../atproto/server";
import { BLOB_MIME } from "./record";

/** The most text a page holds, in bytes: a record is at most 1 MB, with everything else in it. */
export const MAX_TEXT = 500_000;
export const MAX_PICTURES = 100;

export interface Page {
  /** The key of the note's own file in the vault, so that a renamed note keeps its page. */
  rkey: string;
  name: string;
  text: string;
  pictures: Picture[];
  createdAt: string;
}

/** A picture shown in a note: `name` is what the note calls it. */
export interface Picture {
  name: string;
  image: BlobRef;
}

export interface Draft {
  name: string;
  text: string;
  pictures: { name: string; data: Uint8Array }[];
}

/**
 * The notes someone has published. A page is a copy of a note as it was when they published it, in
 * their public repo, where everyone on the server can read it. It says nothing of the rest of the vault:
 * not the note's folder, nor the vault's name.
 */
export class Pages {
  constructor(
    private readonly client: AtpClient,
    private readonly page: PageType,
  ) {}

  link(rkey: string): string {
    return this.page.link
      .replace("{did}", encodeURIComponent(this.client.did ?? "").replaceAll("%3A", ":"))
      .replace("{rkey}", encodeURIComponent(rkey));
  }

  async list(): Promise<Map<string, Page>> {
    const pages = new Map<string, Page>();
    let cursor: string | undefined;
    try {
      do {
        const listed = await this.client.listRecords({
          collection: this.page.type,
          limit: 100,
          cursor,
        });
        for (const { rkey, value } of listed.records) pages.set(rkey, toPage(rkey, value));
        cursor = listed.records.length > 0 ? listed.cursor : undefined;
      } while (cursor);
    } catch (err) {
      if (!(err instanceof XrpcError && err.code === "RepoNotFound")) throw err;
    }
    return pages;
  }

  async publish(rkey: string, { name, text, pictures }: Draft, now = new Date()): Promise<Page> {
    if (new TextEncoder().encode(text).length > MAX_TEXT)
      throw new Error("This note is too long to publish.");
    if (pictures.length > MAX_PICTURES)
      throw new Error(`A page shows at most ${MAX_PICTURES} pictures.`);
    const before = await this.client.getRecord({ collection: this.page.type, rkey });
    const kept: Picture[] = [];
    for (const picture of pictures)
      kept.push({
        name: picture.name,
        image: await this.client.uploadBlob(picture.data, BLOB_MIME),
      });
    const createdAt =
      typeof before?.value.createdAt === "string" ? before.value.createdAt : now.toISOString();
    await this.client.putRecord({
      collection: this.page.type,
      rkey,
      record: {
        $type: this.page.type,
        name,
        text,
        ...(kept.length > 0 && { pictures: kept }),
        createdAt,
        updatedAt: now.toISOString(),
      },
    });
    return { rkey, name, text, pictures: kept, createdAt };
  }

  async unpublish(rkey: string): Promise<void> {
    await this.client.deleteRecord({ collection: this.page.type, rkey });
  }
}

function toPage(rkey: string, value: Record<string, unknown>): Page {
  const text = (field: unknown) => (typeof field === "string" ? field : "");
  return {
    rkey,
    name: text(value.name),
    text: text(value.text),
    pictures: Array.isArray(value.pictures) ? (value.pictures as Picture[]) : [],
    createdAt: text(value.createdAt),
  };
}

/** What a note calls the file it shows: `![[a.png|300]]` and `![alt](a%20b.png)` without the rest. */
export function embedName(link: string, original: string): string {
  const name = link.split("#")[0].split("|")[0].trim();
  if (original.startsWith("![[")) return name;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function isPicture(path: string): boolean {
  return /\.(png|jpe?g|gif|webp)$/i.test(path);
}
