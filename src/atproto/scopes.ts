import type { VaultTypes } from "./server";

// A server outside the public network looks up no permission sets there, so this says what one would.
export function scopeFor({ space, file, about }: VaultTypes): string {
  return [
    "atproto",
    `space:${space}?action=read_self&action=create&action=update&action=delete&collection=${file}&collection=${about}&manage=create`,
    "blob?accept=application/octet-stream",
  ].join(" ");
}
