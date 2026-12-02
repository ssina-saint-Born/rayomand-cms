import { randomBytes } from "node:crypto";
import { getDb, now } from "@/lib/db";

export function slugify(value: string): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 200);
}

export async function uniqueTableSlug(table: string, input: string, excludeId = 0): Promise<string> {
  const base = slugify(input) || "item";
  let candidate = base;
  for (let index = 2; index < 1000; index += 1) {
    const row = await getDb().one(`SELECT id FROM ${table} WHERE slug=$1 AND id<>$2`, candidate, excludeId);
    if (!row) return candidate;
    candidate = `${base}-${index}`;
  }
  return `${base}-${Date.now()}`;
}

export function json(value: unknown, fallback: any = {}): any {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(String(value)); } catch { return fallback; }
}

export function randomKey(): string { return randomBytes(16).toString("hex"); }
export { now };

export function safeEscapeHtml(value: string): string {
  return String(value || "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] || char);
}

export function excerpt(value: string, length = 200): string {
  const plain = safeEscapeHtml(String(value || "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return plain.length > length ? `${plain.slice(0, length)}…` : plain;
}
