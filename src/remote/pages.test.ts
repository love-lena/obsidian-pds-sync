import { describe, expect, test } from "bun:test";
import type { AtpClient } from "../atproto/client";
import { embedName, isPicture, MAX_TEXT, Pages } from "./pages";

const TYPE = "com.example.notes.page";
const DID = "did:plc:abc";

function setup() {
  const records = new Map<string, Record<string, unknown>>();
  const asked: string[] = [];
  const client = {
    did: DID,
    async getRecord({ rkey, space }: { rkey: string; space?: string }) {
      expect(space).toBeUndefined();
      const value = records.get(rkey);
      return value ? { uri: "", cid: "", collection: TYPE, rkey, value } : null;
    },
    async putRecord(put: { collection: string; rkey: string; record: Record<string, unknown> }) {
      expect(put.collection).toBe(TYPE);
      expect(put).not.toHaveProperty("space");
      records.set(put.rkey, put.record);
    },
    async deleteRecord({ rkey }: { rkey: string }) {
      records.delete(rkey);
    },
    async uploadBlob(data: Uint8Array) {
      asked.push(`blob ${data.length}`);
      return {
        $type: "blob",
        ref: { $link: `cid${data.length}` },
        mimeType: "image/png",
        size: data.length,
      };
    },
    // A page a listing at a time, as a store does.
    async listRecords({ cursor }: { cursor?: string }) {
      const keys = [...records.keys()].sort();
      const at = cursor ? keys.indexOf(cursor) + 1 : 0;
      const rkey = keys[at];
      return rkey
        ? {
            records: [{ uri: "", cid: "", collection: TYPE, rkey, value: records.get(rkey)! }],
            cursor: rkey,
          }
        : { records: [] };
    },
  } as unknown as AtpClient;
  const link = "https://notes.example.com/#page/{did}/{rkey}";
  return { records, asked, pages: new Pages(client, { type: TYPE, link }) };
}

describe("a published page", () => {
  test("is the note's text and pictures, and says nothing of the rest of the vault", async () => {
    const { pages, records } = setup();
    const pictures = [{ name: "slime.png", data: new Uint8Array(3) }];
    await pages.publish("k1", { name: "Snails", text: "# Slow\n![[slime.png]]", pictures }, day(1));
    expect(records.get("k1")).toEqual({
      $type: TYPE,
      name: "Snails",
      text: "# Slow\n![[slime.png]]",
      pictures: [
        {
          name: "slime.png",
          image: { $type: "blob", ref: { $link: "cid3" }, mimeType: "image/png", size: 3 },
        },
      ],
      createdAt: day(1).toISOString(),
      updatedAt: day(1).toISOString(),
    });
    expect(pages.link("k1")).toBe("https://notes.example.com/#page/did:plc:abc/k1");
  });

  test("published again keeps the day it was first published, and nothing else of before", async () => {
    const { pages, records } = setup();
    const pictures = [{ name: "a.png", data: new Uint8Array(1) }];
    await pages.publish("k1", { name: "One", text: "one", pictures }, day(1));
    await pages.publish("k1", { name: "Two", text: "two", pictures: [] }, day(2));
    expect(records.get("k1")).toEqual({
      $type: TYPE,
      name: "Two",
      text: "two",
      createdAt: day(1).toISOString(),
      updatedAt: day(2).toISOString(),
    });
  });

  test("is listed until it is unpublished", async () => {
    const { pages } = setup();
    for (const rkey of ["k1", "k2", "k3"])
      await pages.publish(rkey, { name: rkey, text: rkey, pictures: [] });
    expect([...(await pages.list()).keys()]).toEqual(["k1", "k2", "k3"]);
    await pages.unpublish("k2");
    expect([...(await pages.list()).values()].map((page) => page.text)).toEqual(["k1", "k3"]);
  });

  test("that is too long is refused before anything is sent", async () => {
    const { pages, records, asked } = setup();
    const pictures = [{ name: "a.png", data: new Uint8Array(1) }];
    const text = "é".repeat(MAX_TEXT / 2 + 1);
    expect(pages.publish("k1", { name: "Long", text, pictures })).rejects.toThrow("too long");
    expect(records.size + asked.length).toBe(0);
  });
});

test("a picture goes by what the note calls it", () => {
  expect(embedName("a b.png|300", "![[a b.png|300]]")).toBe("a b.png");
  expect(embedName("a%20b.png", "![alt](a%20b.png)")).toBe("a b.png");
  expect(embedName("100%.png", "![[100%.png]]")).toBe("100%.png");
  expect(embedName("100%.png", "![](100%.png)")).toBe("100%.png");
  expect(["a.PNG", "b.jpeg", "c.pdf", "png"].map(isPicture)).toEqual([true, true, false, false]);
});

function day(n: number): Date {
  return new Date(Date.UTC(2026, 0, n));
}
