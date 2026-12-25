# PDS Sync (own server)

A fork of [PDS Sync](https://github.com/Moshyfawn/obsidian-pds-sync) by [moshyfawn](https://moshyfawn.dev), which syncs an Obsidian vault across devices through an [Atmosphere](https://atproto.com) account. This fork is for people who run a server of their own that isn't part of the public network. If your account is on the public network, use the original: it's in Obsidian's community plugins.

- **Whole vault.** Notes, canvases, bases and attachments sync both ways, on desktop and mobile.
- **No lost edits.** Edits to different parts of a note merge. Overlapping edits keep both versions as a conflicted copy.
- **Encryption if you want it.** Without it, your server can show you your notes and share them with people you choose. With it, only your devices can read the vault.

## What differs from the original

- You sign in at a server's address, not with a handle. The server says which PDS it runs and which OAuth client signs in there.
- A vault that isn't encrypted is kept as readable records: a note's path and its text, in record types the server names. End-to-end encryption is off unless you turn it on.
- A vault is a space with a list of members, empty at first, so that it can be shared later.
- Attachments are recorded with the media type the server finds them to have.
- Publishing a note puts a copy of it, as it is then, where everyone on your server can read it. The original publishes blog posts to the public network, and keeps them in step with the note.
- A save names the version it was made from. Where the server checks that (`swapRecord` on a space's writes), a save that another program got in before is refused and made again from the newer version, so neither overwrites the other. Where it doesn't, it is as in the original: the next sync finds the overwritten version and merges it.
- The upgrade from version 1 is left out.
- It has its own plugin id, so it can be installed beside the original.

## Getting started

1. **Build it.** `bun ci && bun run build`, then put `main.js` and `manifest.json` in `.obsidian/plugins/pds-sync-own-server/` in your vault, and turn the plugin on in **Settings → Community plugins**.
2. **Sign in.** In the plugin's settings, enter your server's address and select **Sign in**. Your browser opens, then returns you to Obsidian.
3. **Connect the vault.** Choose to create a new remote vault, or connect to one you already have.

It needs Obsidian 1.13.4 or later.

> **If you turn encryption on, keep your recovery key.** Without it or your encryption password, nobody can decrypt your vault.

## Publishing a note

Where the server has a place for published notes, a note's menu has **Publish**. It puts a copy of that one note, with the pictures in it, where everyone on the server can read it, and copies a link to it. The rest of the vault stays as private as it was, and the page says nothing of the note's folder.

- A page changes only when you publish the note again. The status bar says when the note has changed since.
- **Unpublish** takes the page down. Someone may have kept what they read.
- Deleting or excluding a note doesn't take its page down. You're told when you delete one that is published.

## What the server provides

`GET /.well-known/obsidian-pds-sync` at the address the person types, over HTTPS:

```json
{
  "name": "Our notes",
  "pds": "https://store.example.com",
  "client_id": "https://notes.example.com/client.json",
  "redirect_uri": "https://notes.example.com/signed-in",
  "vault": {
    "space": "com.example.notes.vault",
    "file": "com.example.notes.file",
    "about": "com.example.notes.about"
  },
  "page": {
    "type": "com.example.notes.page",
    "link": "https://notes.example.com/pages/{did}/{rkey}"
  }
}
```

- `pds` supports spaces with the `com.atproto.memberspace.policy` policy, and answers `com.atproto.repo.describeRepo` for its accounts.
- `client_id` is the OAuth client document. It allows the scopes that `src/atproto/scopes.ts` asks for.
- `redirect_uri` is on the same address. Its page passes the answer in the URL's fragment to `obsidian://pds-sync-own-server?…`.
- `vault` names the space type for a vault, the record type for each file, and the record type for the vault's name and settings. `src/remote/record.ts` describes a file's record.
- `page` is optional: the record type for a published note, and the address on the same server that shows one. The records are in their owner's public repo. `src/remote/pages.ts` describes one.

A link to `obsidian://pds-sync-own-server?server=<address>` opens the plugin with that address filled in. Nothing is saved until the person agrees to it.

## Privacy

- **Network.** The plugin talks only to the server whose address you entered and the PDS that server names. No analytics.
- **Encryption off.** The people who run your server can read the vault.
- **Published notes.** Everyone on the server can read a note you publish, whether or not the vault is encrypted.
- **Sign-in.** Your session is kept in Obsidian's own storage on each device, where other plugins you've turned on could read it.
- **Config stays local.** `.obsidian/` never syncs.

## Develop

```sh
bun ci
bun run dev
bun test
```

Branch `main` follows the original. This fork's changes are on a branch of their own, on top of one of the original's commits.

## License

MIT, as the original. Copyright (c) 2026 moshyfawn.
