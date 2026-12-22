import { toBase64 } from "@atcute/multibase";
import { fromBase64 } from "../codec/aead";
import { type FileKind, isTombstone, type RecordState } from "../codec/codec";
import { ENVELOPE_START, openEnvelope, sealEnvelope } from "../codec/envelope";
import type { BlobRef, Payload } from "./remote";

export const BLOB_MIME = "application/octet-stream";
const DAMAGED_FILE = "A file in your remote vault is damaged.";

/**
 * How a file is kept in the space. One that isn't encrypted is a record anyone let into the space can
 * read without this plugin: its path, its kind and its text, or the blob that holds it. The bytes the
 * sync engine compares are made again from those fields, and are the same ones.
 *
 *   a note       { path, kind, parent, ancestors?, text }
 *   other bytes  { path, kind, parent, ancestors?, data }   small, and not text
 *   a large file { path, kind, parent, ancestors?, file }   a blob
 *   a deletion   { deleted, parent, ancestors? }
 *   encrypted    { sealed, blobs }
 *
 * `types` is what the store says each blob is, by CID: it looks at the bytes, and takes a record that
 * says otherwise for a mistake.
 */
export function toRecord(
  $type: string,
  { bytes, blobs }: Payload,
  types: ReadonlyMap<string, string> = new Map(),
): Record<string, unknown> {
  const blobOf = ({ cid, size }: BlobRef) => ({
    $type: "blob",
    ref: { $link: cid },
    mimeType: types.get(cid) ?? BLOB_MIME,
    size,
  });
  if (bytes[0] !== ENVELOPE_START)
    return { $type, sealed: $bytes(bytes), blobs: blobs.map(blobOf) };
  const state = openEnvelope(bytes);
  const lineage = {
    parent: state.parent,
    ...(state.ancestors?.length && { ancestors: state.ancestors }),
  };
  if (isTombstone(state))
    return { $type, deleted: new Date(state.deleted).toISOString(), ...lineage };
  const { path, kind, content } = state;
  const kept = "blob" in content ? { file: blobOf(content.blob) } : inlineFields(content.inline);
  return { $type, path, kind, ...lineage, ...kept };
}

/** What a record says its blobs are. */
export function blobTypes(value: Record<string, unknown>): [cid: string, type: string][] {
  const blobs: unknown[] = Array.isArray(value.blobs) ? value.blobs : [value.file];
  return blobs.flatMap((blob) => {
    const { ref, mimeType } = (blob ?? {}) as { ref?: { $link?: unknown }; mimeType?: unknown };
    return typeof ref?.$link === "string" && typeof mimeType === "string"
      ? [[ref.$link, mimeType]]
      : [];
  });
}

export function toPayload(value: Record<string, unknown>): Payload {
  if (value.sealed !== undefined) {
    const blobs = Array.isArray(value.blobs) ? value.blobs : [];
    return { bytes: bytesOf(value.sealed), blobs: blobs.map(refOf) };
  }
  const state = stateOf(value);
  const blob = !isTombstone(state) && "blob" in state.content ? [state.content.blob] : [];
  return { bytes: sealEnvelope(state), blobs: blob };
}

function stateOf(value: Record<string, unknown>): RecordState {
  const parent = typeof value.parent === "string" ? value.parent : null;
  const ancestors = Array.isArray(value.ancestors)
    ? { ancestors: value.ancestors.filter((a) => typeof a === "string") }
    : {};
  if (typeof value.deleted === "string") {
    const deleted = Date.parse(value.deleted);
    if (parent === null || Number.isNaN(deleted)) throw damaged("a deletion that names no file");
    return { deleted, parent, ...ancestors };
  }
  const { path, text } = value;
  if (typeof path !== "string") throw damaged("no path");
  const kind = value.kind as FileKind;
  if (value.file !== undefined)
    return { path, kind, parent, ...ancestors, content: { blob: refOf(value.file) } };
  const inline = typeof text === "string" ? new TextEncoder().encode(text) : bytesOf(value.data);
  return { path, kind, parent, ...ancestors, content: { inline } };
}

function inlineFields(bytes: Uint8Array) {
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    };
  } catch {
    return { data: $bytes(bytes) };
  }
}

function $bytes(bytes: Uint8Array): { $bytes: string } {
  return { $bytes: toBase64(bytes) };
}

function bytesOf(value: unknown): Uint8Array {
  const data = (value as { $bytes?: unknown } | undefined)?.$bytes;
  if (typeof data !== "string") throw damaged("no content");
  return fromBase64(data);
}

function refOf(value: unknown): BlobRef {
  const { ref, size } = (value ?? {}) as { ref?: { $link?: unknown }; size?: unknown };
  if (typeof ref?.$link !== "string" || typeof size !== "number") throw damaged("a malformed blob");
  return { cid: ref.$link, size };
}

function damaged(cause: string): Error {
  return new Error(DAMAGED_FILE, { cause });
}
