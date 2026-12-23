import type { OwnServer } from "./server";

// A server outside the public network looks up no permission sets there, so this says what one would.
export function scopeFor({ types, page }: Pick<OwnServer, "types" | "page">): string {
  const { space, file, about } = types;
  return [
    "atproto",
    `space:${space}?action=read_self&action=create&action=update&action=delete&collection=${file}&collection=${about}&manage=create`,
    ...(page ? [`repo:${page.type}`] : []),
    "blob?accept=application/octet-stream",
  ].join(" ");
}
