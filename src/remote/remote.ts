export interface BlobRef {
  cid: string;
  size: number;
}

export interface Payload {
  bytes: Uint8Array;
  blobs: BlobRef[];
}

export interface RemoteRecord {
  rkey: string;
  payload: Payload;
}

export type RemoteOp =
  | { type: "put"; rkey: string; payload: Payload }
  | { type: "delete"; rkey: string };

export type RemoteChanges =
  | { truncated: false; rev: string; ops: RemoteOp[] }
  | { truncated: true };

export interface RemoteListing {
  rev: string;
  records: RemoteRecord[];
}

/** Somebody saved the record after the version this write was made from. Nothing was written. */
export class MovedOn extends Error {
  constructor(rkey: string) {
    super(`${rkey} has changed in the remote vault since it was read`);
    this.name = "MovedOn";
  }
}

export interface Remote {
  /**
   * `over` is the version the write was made from, as the sha256 of its payload's bytes: `MovedOn` if
   * the record holds another. A record that is gone is written again whatever it says.
   */
  put(rkey: string, payload: Payload, over?: string): Promise<void>;
  delete(rkey: string): Promise<void>;
  changesSince(rev: string): Promise<RemoteChanges>;
  listAll(): Promise<RemoteListing>;
  blobLimit(): Promise<number>;
  putBlob(data: Uint8Array): Promise<BlobRef>;
  getBlob(ref: BlobRef): Promise<Uint8Array>;
}
