import { describe, expect, test } from "bun:test";
import { scopeFor } from "./scopes";
import { CONNECT_PATH, discoverServer, OwnServerResolver, serverAddress } from "./server";

const HOME = "https://notes.example.com";
const said = {
  name: "Our notes",
  pds: "https://store.example.com",
  client_id: `${HOME}/client.json`,
  redirect_uri: `${HOME}/signed-in`,
  vault: {
    space: "com.example.notes.vault",
    file: "com.example.notes.file",
    about: "com.example.notes.about",
  },
};
const answers = (body: unknown) => async (url: string) => {
  if (url !== HOME + CONNECT_PATH) throw new Error(`404 ${url}`);
  return body;
};

describe("a server of its own", () => {
  test("is typed as a host or a full address, and only over https", () => {
    expect(serverAddress(" notes.example.com ")).toBe(HOME);
    expect(serverAddress(`${HOME}/some/page?x=1`)).toBe(HOME);
    expect(serverAddress("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    for (const typed of [
      "",
      "http://notes.example.com",
      "file:///etc",
      "https://a@notes.example.com",
    ])
      expect(serverAddress(typed)).toBeNull();
  });

  test("says where accounts are kept, which client signs in and what it calls a vault", async () => {
    expect(await discoverServer(HOME, answers(said))).toEqual({
      address: HOME,
      name: "Our notes",
      pds: said.pds,
      clientId: said.client_id,
      redirectUri: said.redirect_uri,
      types: said.vault,
    });
  });

  test("is refused when it is unreachable, incomplete, or sends the sign-in elsewhere", () => {
    expect(discoverServer("https://other.example", answers(said))).rejects.toThrow(
      "Couldn't reach",
    );
    expect(
      discoverServer(HOME, answers({ ...said, pds: "http://store.example.com" })),
    ).rejects.toThrow("doesn't sync");
    expect(
      discoverServer(HOME, answers({ ...said, redirect_uri: "https://evil.example/" })),
    ).rejects.toThrow("another address");
    // The names go into the access asked for, so nothing but a name will do.
    for (const vault of [
      undefined,
      { ...said.vault, file: undefined },
      { ...said.vault, about: said.vault.file },
      { ...said.vault, space: "com.example.notes.vault?authority=*" },
    ])
      expect(discoverServer(HOME, answers({ ...said, vault }))).rejects.toThrow("doesn't sync");
  });

  test("may have a place for published notes, on its own address", async () => {
    const page = { type: "com.example.notes.page", link: `${HOME}/#page/{did}/{rkey}` };
    const server = await discoverServer(HOME, answers({ ...said, page }));
    expect(server.page).toEqual(page);
    expect(scopeFor(server).split(" ")).toContain("repo:com.example.notes.page");
    for (const wrong of [
      { ...page, type: "*" },
      { ...page, link: "https://evil.example/{did}/{rkey}" },
      { ...page, link: `${HOME}/{did}` },
    ]) {
      const without = await discoverServer(HOME, answers({ ...said, page: wrong }));
      expect(without.page).toBeUndefined();
      expect(scopeFor(without)).not.toContain("repo:");
    }
  });

  test("is asked who an account is, and believed only about that account", async () => {
    const resolver = new OwnServerResolver(said.pds, async () => ({
      did: "did:plc:abc",
      handle: "ada.test",
    }));
    expect(await resolver.resolve("did:plc:abc")).toEqual({
      did: "did:plc:abc",
      handle: "ada.test",
      pds: `${said.pds}/`,
    });
    expect(resolver.resolve("did:plc:other")).rejects.toThrow("another account");
  });
});
