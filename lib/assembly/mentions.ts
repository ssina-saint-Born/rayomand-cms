import { getDb } from "@/lib/db";
import { getAssemblySettings } from "./settings";

export interface ParsedMention {
  handle: string;
  userId: number | null;
}

const MENTION_RE = /(?:^|[\s(])@([A-Za-z0-9_.-]{2,64})/g;

// Returns the raw mentions in order of appearance, resolved against user
// accounts. Unknown handles stay as userId=null so the caller can decide
// whether to drop them or keep them as plain text.
export async function parseMentions(body: string): Promise<ParsedMention[]> {
  const settings = await getAssemblySettings();
  if (!settings.mentions) return [];
  const text = String(body || "");
  const handles = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) handles.add(match[1].toLowerCase());
  if (!handles.size) return [];
  const list = Array.from(handles);
  const rows = await getDb().many(
    `SELECT id, LOWER(username) AS username FROM users WHERE LOWER(username) = ANY($1::text[])`,
    list,
  );
  const byName = new Map(rows.map((row) => [String(row.username), Number(row.id)]));
  return list.map((handle) => ({ handle, userId: byName.get(handle) ?? null }));
}

export async function notificationRecipients(body: string, excludeUserId: number): Promise<number[]> {
  const settings = await getAssemblySettings();
  if (!settings.mentions || !settings.sendMentions) return [];
  const mentions = await parseMentions(body);
  return Array.from(new Set(
    mentions.map((mention) => mention.userId).filter((id): id is number => !!id && id !== excludeUserId),
  ));
}
