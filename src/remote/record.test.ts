import { expect, test } from "bun:test";
import fc from "fast-check";
import { sealEnvelope } from "../codec/envelope";
import { blobTypes, toPayload, toRecord } from "./record";

const FILE = "com.example.notes.file";
const text = (s: string) => new TextEncoder().encode(s);
const version = { parent: "a".repeat(64), ancestors: ["b".repeat(64)] };

test("a note is kept as its path and its text", () => {
  const bytes = sealEnvelope({
    path: "Ideas/Tide pools.md",
    kind: "markdown",
    parent: null,
    content: { inline: text("# Tide pools\n\nSee [[Crabs]].\n") },
  });
  expect(toRecord(FILE, { bytes, blobs: [] })).toEqual({
    $type: FILE,
    path: "Ideas/Tide pools.md",
    kind: "markdown",
    parent: null,
    text: "# Tide pools\n\nSee [[Crabs]].\n",
  });
});

test("every payload comes back from its record byte for byte", async () => {
  const same = async (bytes: Uint8Array, blobs: { cid: string; size: number }[] = []) => {
    const record = (await Response.json(toRecord(FILE, { bytes, blobs })).json()) as Record<
      string,
      unknown
    >;
    expect(toPayload(record)).toEqual({ bytes, blobs });
  };
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.string({ unit: "binary" }).map(text), fc.uint8Array()),
      fc.string({ minLength: 1 }),
      async (inline, path) => {
        await same(sealEnvelope({ path, kind: "markdown", ...version, content: { inline } }));
      },
    ),
  );
  await same(
    sealEnvelope({
      path: "bom.md",
      kind: "markdown",
      parent: null,
      content: { inline: text("\uFEFF# x\r\n") },
    }),
  );
  const blob = { cid: "bafkreiabc", size: 70_000 };
  await same(sealEnvelope({ path: "a.png", kind: "attachment", ...version, content: { blob } }), [
    blob,
  ]);
  await same(sealEnvelope({ deleted: 1_790_000_000_123, ...version }));
  await same(new Uint8Array([1, 2, 3]), [blob]);
});

test("a blob is said to be what the store found it to be", () => {
  const blob = { cid: "bafkreiabc", size: 70_000 };
  const bytes = sealEnvelope({
    path: "a.png",
    kind: "attachment",
    parent: null,
    content: { blob },
  });
  const record = toRecord(FILE, { bytes, blobs: [blob] }, new Map([[blob.cid, "image/png"]]));
  expect(record.file).toMatchObject({ mimeType: "image/png" });
  expect(blobTypes(record)).toEqual([[blob.cid, "image/png"]]);
  expect(blobTypes(toRecord(FILE, { bytes: new Uint8Array([1]), blobs: [blob] }))).toEqual([
    [blob.cid, "application/octet-stream"],
  ]);
});
