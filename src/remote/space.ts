import { type AtpClient, type RepoOp, type SpaceRef, XrpcError } from "../atproto/client";
import { sha256Hex } from "../util/hash";
import { tidTime } from "../util/tid";
import { BLOB_MIME, blobTypes, toPayload, toRecord } from "./record";
import {
  type BlobRef,
  MovedOn,
  type Payload,
  type Remote,
  type RemoteChanges,
  type RemoteListing,
  type RemoteOp,
} from "./remote";

const PAGE = 1000;
const FALLBACK_BLOB_LIMIT = 5 * 1024 * 1024;
const NO_REV = "";

export class SpacesUnsupportedError extends Error {
  constructor() {
    super("Your hosting provider doesn't support spaces yet.");
    this.name = "SpacesUnsupportedError";
  }
}

export class SpaceRemote implements Remote {
  private limit: Promise<number> | null = null;
  /** What the store says each blob is, from its uploads and from the records read. */
  private readonly types = new Map<string, string>();
  /** The CID each record had when it was last read or written here, null for one that was gone. */
  private readonly cids = new Map<string, string | null>();

  constructor(
    private readonly client: AtpClient,
    private readonly space: SpaceRef,
  ) {}

  put(rkey: string, payload: Payload, over?: string): Promise<void> {
    return supported(async () => {
      // A file that was only renamed keeps its blob, and since a restart nobody has read its record.
      if (payload.blobs.some(({ cid }) => !this.types.has(cid))) await this.readTypes(rkey);
      const swapRecord = over === undefined ? undefined : await this.cidOver(rkey, over);
      try {
        const { cid } = await this.client.putRecord({
          space: this.space,
          collection: this.client.types.file,
          rkey,
          record: toRecord(this.client.types.file, payload, this.types),
          swapRecord,
        });
        this.cids.set(rkey, cid);
      } catch (err) {
        this.cids.delete(rkey);
        throw isXrpc(err, "InvalidSwap") ? new MovedOn(rkey) : err;
      }
    });
  }

  delete(rkey: string): Promise<void> {
    return supported(async () => {
      await this.client.deleteRecord({
        space: this.space,
        collection: this.client.types.file,
        rkey,
      });
      this.cids.set(rkey, null);
    });
  }

  changesSince(rev: string): Promise<RemoteChanges> {
    return supported(async () => {
      const latest = new Map<string, RepoOp>();
      let seen = 0;
      let head: string;
      let cursor: string | undefined;
      try {
        do {
          const page = await this.client.listRepoOps(this.space, {
            since: rev === NO_REV ? undefined : rev,
            cursor,
            limit: PAGE,
          });
          seen += page.ops.length;
          for (const op of page.ops) {
            if (op.collection !== this.client.types.file) continue;
            latest.delete(op.rkey);
            latest.set(op.rkey, op);
          }
          head = page.rev;
          cursor = page.cursor;
        } while (cursor);
      } catch (err) {
        if (isXrpc(err, "RepoNotFound") && rev === NO_REV)
          return { truncated: false, rev, ops: [] };
        if (isXrpc(err, "RepoNotFound") || isXrpc(err, "InvalidCursor")) return { truncated: true };
        throw err;
      }
      if (rev !== NO_REV && seen === 0 && head !== rev) return { truncated: true };
      const ops: RemoteOp[] = [];
      for (const op of latest.values()) ops.push(await this.toOp(op));
      return { truncated: false, rev: head, ops };
    });
  }

  listAll(): Promise<RemoteListing> {
    return supported(async () => {
      const rev = await this.latestRev();
      const records = [];
      this.cids.clear();
      let cursor: string | undefined;
      do {
        const page = await this.client.listRecords({
          space: this.space,
          collection: this.client.types.file,
          limit: PAGE,
          cursor,
        });
        for (const record of page.records) {
          this.cids.set(record.rkey, record.cid);
          records.push({ rkey: record.rkey, payload: this.payloadOf(record.value) });
        }
        cursor = page.cursor;
      } while (cursor);
      return { rev, records };
    });
  }

  blobLimit(): Promise<number> {
    if (!this.limit) {
      this.limit = supported(
        async () => (await this.client.describeServer()).blobUploadLimit ?? FALLBACK_BLOB_LIMIT,
      );
      this.limit.catch(() => {
        this.limit = null;
      });
    }
    return this.limit;
  }

  putBlob(data: Uint8Array): Promise<BlobRef> {
    return supported(async () => {
      const blob = await this.client.uploadBlob(data, BLOB_MIME);
      this.types.set(blob.ref.$link, blob.mimeType);
      return { cid: blob.ref.$link, size: blob.size };
    });
  }

  getBlob(ref: BlobRef): Promise<Uint8Array> {
    return supported(() => this.client.getBlob(this.space, ref.cid));
  }

  private payloadOf(value: Record<string, unknown>): Payload {
    for (const [cid, type] of blobTypes(value)) this.types.set(cid, type);
    return toPayload(value);
  }

  /** The CID of the version that `over` names. After a restart that takes a read. */
  private async cidOver(rkey: string, over: string): Promise<string | null> {
    const known = this.cids.get(rkey);
    if (known !== undefined) return known;
    const found = await this.client.getRecord({
      space: this.space,
      collection: this.client.types.file,
      rkey,
    });
    if (!found) return null;
    if ((await sha256Hex(this.payloadOf(found.value).bytes)) !== over) throw new MovedOn(rkey);
    return found.cid;
  }

  private async readTypes(rkey: string): Promise<void> {
    const found = await this.client.getRecord({
      space: this.space,
      collection: this.client.types.file,
      rkey,
    });
    if (found) for (const [cid, type] of blobTypes(found.value)) this.types.set(cid, type);
  }

  private async latestRev(): Promise<string> {
    try {
      return await this.client.latestRev(this.space);
    } catch (err) {
      if (isXrpc(err, "RepoNotFound")) return NO_REV;
      throw err;
    }
  }

  private async toOp(op: RepoOp): Promise<RemoteOp> {
    const found =
      op.cid === null || op.value
        ? op
        : await this.client.getRecord({
            space: this.space,
            collection: this.client.types.file,
            rkey: op.rkey,
          });
    this.cids.set(op.rkey, (found?.value && found.cid) ?? null);
    if (!found?.value) return { type: "delete", rkey: op.rkey };
    return { type: "put", rkey: op.rkey, payload: this.payloadOf(found.value) };
  }
}

export function listVaultSpaces(client: AtpClient): Promise<SpaceRef[]> {
  return supported(async () => {
    const spaces: SpaceRef[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listSpaces({ spaceType: client.types.space, limit: 100, cursor });
      spaces.push(...page.spaces.map((s) => s.space));
      cursor = page.cursor;
    } while (cursor);
    return spaces;
  });
}

export function lastWritten(client: AtpClient, space: SpaceRef): Promise<Date | null> {
  return supported(async () => {
    try {
      return tidTime(await client.latestRev(space));
    } catch (err) {
      if (isXrpc(err, "RepoNotFound")) return null;
      throw err;
    }
  });
}

/** `name` is null for an encrypted vault, whose name the store isn't told. */
export function createVaultSpace(client: AtpClient, name: string | null): Promise<SpaceRef> {
  const plain = name === null ? "" : spaceName(name);
  return supported(async () => {
    const taken = new Set((await listVaultSpaces(client)).map(vaultIdOf));
    let skey = plain || newVaultId();
    for (let n = 2; taken.has(skey); n++) skey = `${plain}-${n}`;
    return client.createSpace({ spaceType: client.types.space, skey });
  });
}

/** "Research notes" as `research-notes`, a name that a person can type and an address can hold. */
export function spaceName(name: string): string {
  return name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replaceAll(/^-+|-+$/g, "");
}

export function vaultIdOf(space: SpaceRef): string {
  return space.split("/")[3] ?? "";
}

export function spaceOwner(space: SpaceRef): string {
  return space.split("/")[1] ?? "";
}

export async function supported<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw spacesUnsupported(err) ? new SpacesUnsupportedError() : err;
  }
}

function spacesUnsupported(err: unknown): boolean {
  if (!(err instanceof XrpcError)) return false;
  return (
    err.status === 501 ||
    err.status === 404 ||
    err.code === "MethodNotImplemented" ||
    /No service configured|rpc:com\.atproto\.space/.test(err.message)
  );
}

function isXrpc(err: unknown, code: string): boolean {
  return err instanceof XrpcError && err.code === code;
}

const KEY_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

function newVaultId(): string {
  return [...crypto.getRandomValues(new Uint8Array(13))]
    .map((b) => KEY_ALPHABET[b % KEY_ALPHABET.length])
    .join("");
}
