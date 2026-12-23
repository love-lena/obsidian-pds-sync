import type { ResolvedActor } from "@atcute/identity-resolver";
import { isNsid } from "@atcute/lexicons/syntax";

/**
 * A server that isn't part of the public network: its accounts aren't in the public directory, and it
 * can't read this plugin's own client document. It says what the plugin needs at CONNECT_PATH.
 */
export interface OwnServer {
  /** The address the person typed and agreed to. */
  address: string;
  name: string;
  /** The PDS that keeps their account. */
  pds: string;
  clientId: string;
  redirectUri: string;
  types: VaultTypes;
  /** Where a note goes that its owner publishes. A server that has no such place leaves it out. */
  page?: PageType;
}

/** What the server calls a vault and the records in it: names of its own, so that it can show them. */
export interface VaultTypes {
  /** The type of the space that holds a vault. */
  space: string;
  /** The collection with a record for each file. */
  file: string;
  /** The collection with the vault's own name and settings. */
  about: string;
}

/** A published note: a record in its owner's public repo, which everyone on the server can read. */
export interface PageType {
  /** The collection with a record for each published note. */
  type: string;
  /** The address that shows one, with `{did}` and `{rkey}` where its owner and its key go. */
  link: string;
}

export const CONNECT_PATH = "/.well-known/obsidian-pds-sync";

export type FetchJson = (url: string) => Promise<unknown>;

/** `notes.example.com`, or a full address, as an origin. Null for anything else. */
export function serverAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return secure(url) && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

export async function discoverServer(address: string, fetchJson: FetchJson): Promise<OwnServer> {
  const host = new URL(address).host;
  let said: Record<string, unknown>;
  try {
    said = (await fetchJson(address + CONNECT_PATH)) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Couldn't reach ${host}, or it doesn't sync Obsidian vaults.`, { cause: err });
  }
  const pds = origin(said?.pds);
  const clientId = link(said?.client_id);
  const redirectUri = link(said?.redirect_uri);
  const types = vaultTypes(said?.vault);
  if (!pds || !clientId || !redirectUri || !types)
    throw new Error(`${host} doesn't sync Obsidian vaults.`);
  // The sign-in answer goes only to the address the person agreed to.
  if (new URL(redirectUri).origin !== address)
    throw new Error(`${host} sends sign-ins to another address.`);
  const name = typeof said.name === "string" && said.name.trim() ? said.name.trim() : host;
  const page = pageType(said.page, address);
  return { address, name, pds, clientId, redirectUri, types, ...(page && { page }) };
}

/** Asks the server itself who an account is: it is the only one that keeps its accounts. */
export class OwnServerResolver {
  constructor(
    private readonly pds: string,
    private readonly fetchJson: FetchJson,
  ) {}

  async resolve(actor: string): Promise<ResolvedActor> {
    const url = new URL("/xrpc/com.atproto.repo.describeRepo", this.pds);
    url.searchParams.set("repo", actor);
    const said = (await this.fetchJson(url.href)) as { did?: unknown; handle?: unknown } | null;
    const { did, handle } = said ?? {};
    if (typeof did !== "string" || typeof handle !== "string" || ![did, handle].includes(actor))
      throw new Error(`Your server answered for another account than ${actor}.`);
    return { did, handle, pds: new URL(this.pds).href } as ResolvedActor;
  }
}

function secure(url: URL): boolean {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))
  );
}

function vaultTypes(value: unknown): VaultTypes | null {
  const { space, file, about } = (value ?? {}) as Record<string, unknown>;
  return isNsid(space) && isNsid(file) && isNsid(about) && file !== about
    ? { space, file, about }
    : null;
}

function pageType(value: unknown, address: string): PageType | null {
  const { type, link: shown } = (value ?? {}) as Record<string, unknown>;
  if (!isNsid(type) || typeof shown !== "string") return null;
  const usable =
    shown.startsWith(`${address}/`) && ["{did}", "{rkey}"].every((part) => shown.includes(part));
  return usable ? { type, link: shown } : null;
}

function link(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return secure(new URL(value)) ? value : null;
  } catch {
    return null;
  }
}

function origin(value: unknown): string | null {
  const url = link(value);
  return url && new URL(url).origin;
}
