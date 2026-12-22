import { ConfirmationModal, type App } from "obsidian";

/**
 * A link can open this plugin with a server's address filled in. Anyone can make such a link, and the
 * vault would go to the server it names, so nothing is saved until the person agrees to that address.
 */
export function confirmServer(app: App, address: string, agreed: () => Promise<void>): void {
  new ConfirmationModal(app)
    .setTitle(`Sync ${app.vault.getName()} with ${new URL(address).host}?`)
    .setContent(
      "You'll sign in there in your browser. Then this vault's notes and attachments can sync with your account on that server. Only continue if you know this address.",
    )
    .addButton((b) => b.setButtonText("Sign in").setCta().onClick(agreed))
    .addCancelButton()
    .open();
}
