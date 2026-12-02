import { cookies } from "next/headers";
import crypto from "node:crypto";

export function cartKey(): string {
  const jar = cookies();
  let key = jar.get("ry_cart")?.value;
  if (!key) {
    // One-release migration: preserve an active cart from the legacy cookie.
    key = jar.get("wc_cart")?.value || crypto.randomBytes(16).toString("hex");
    jar.set("ry_cart", key, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 30 * 86400 });
  }
  return key;
}