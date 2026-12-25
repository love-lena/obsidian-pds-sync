import { expect, test } from "bun:test";
import { type AtpClient, XrpcError } from "../atproto/client";
import { PlainCodec } from "../codec/plain";
import { sha256Hex } from "../util/hash";
import { MovedOn } from "./remote";
import { SpaceRemote } from "./space";

/** A store that checks `swapRecord`, with the one record. */
class Store {
  readonly types = { file: "example.file" };
  record: { cid: string; value: Record<string, unknown> } | null = null;
  reads = 0;

  async putRecord({ record, swapRecord }: { record: never; swapRecord?: string | null }) {
    if (swapRecord !== undefined && swapRecord !== (this.record?.cid ?? null))
      throw new XrpcError("InvalidSwap", 400, "record was at another");
    this.record = { cid: `cid${Number(this.record?.cid.slice(3) ?? 0) + 1}`, value: record };
    return { uri: "", cid: this.record.cid };
  }

  async getRecord() {
    this.reads++;
    return this.record && { uri: "", collection: "", rkey: "a", ...this.record };
  }
}

const note = (words: string) =>
  new PlainCodec().encode("a", {
    path: "a.md",
    kind: "markdown",
    parent: null,
    content: { inline: new TextEncoder().encode(words) },
  });

test("a write names the version it was made from, and is refused over another", async () => {
  const store = new Store();
  const opened = () => new SpaceRemote(store as unknown as AtpClient, "at:space/x/y/z");
  const [one, two, three] = await Promise.all(["1", "2", "3"].map(note));
  const over = (p: { bytes: Uint8Array }) => sha256Hex(p.bytes);

  const mine = opened();
  await mine.put("a", one);
  await mine.put("a", two, await over(one));
  expect(store.reads).toBe(0);

  // After a restart the CID isn't known, so the record is read to see that it is the one meant.
  const theirs = opened();
  await expect(theirs.put("a", three, await over(one))).rejects.toThrow(MovedOn);
  await theirs.put("a", three, await over(two));
  expect(store.reads).toBe(2);

  await expect(mine.put("a", one, await over(two))).rejects.toThrow(MovedOn);
  expect(store.record?.value.text).toBe("3");
});
