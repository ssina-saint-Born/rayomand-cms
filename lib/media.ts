import fs from "node:fs";
import path from "node:path";
import { getDb, now, withTransaction } from "./db";
import { getLanguages } from "./languages";
import { invalidateEntityTypeCache } from "./cache";
import { ROLE_RANK, type Media, type Role, type User } from "./types";

/** Media is embedded in posts, products and layouts: drop every locale's media reads. */
export async function invalidateMediaCache(): Promise<void> {
  for (const language of await getLanguages(false)) await invalidateEntityTypeCache(language.slug, "media");
}

export const PUBLIC_MEDIA_DIR = path.join(process.cwd(), "public", "uploads");
// Private files must stay outside the web root, and inside `data/` so the
// Docker `appdata` volume keeps them across container replacements.
export const PRIVATE_MEDIA_DIR = path.join(process.cwd(), "data", "media");

export function mediaDirectory(visibility: "public" | "private"): string {
  return visibility === "private" ? PRIVATE_MEDIA_DIR : PUBLIC_MEDIA_DIR;
}

export function mediaFilePath(media: Pick<Media, "stored_name" | "visibility">): string {
  return path.join(mediaDirectory(media.visibility || "public"), path.basename(media.stored_name));
}

export function removeStoredMedia(media: Pick<Media, "stored_name" | "visibility">): void {
  fs.rmSync(mediaFilePath(media), { force: true });
}

/** Lock every row that can share a stored file, in a stable order for create/delete races. */
async function lockMediaFileGroup(id: number): Promise<Media[]> {
  return getDb().many(`
    WITH source AS (
      SELECT id, stored_name, COALESCE(NULLIF(translation_id, 0), id) AS translation_group
      FROM media WHERE id=$1
    )
    SELECT m.* FROM media m
    JOIN source s ON m.id=s.id OR m.stored_name=s.stored_name
      OR m.translation_id=s.translation_group OR m.id=s.translation_group
    ORDER BY m.id
    FOR UPDATE OF m
  `, id) as Promise<Media[]>;
}

function withUrl(m: Media): Media {
  const visibility = m.visibility === "private" ? "private" : "public";
  return {
    ...m,
    visibility,
    access_role: (m.access_role || "subscriber") as Role,
    url: visibility === "private" ? `/api/content/media/${m.id}/file` : `/uploads/${m.stored_name}`,
  };
}

export function canViewMedia(user: User | null | undefined, media: Pick<Media, "visibility" | "access_role" | "uploaded_by">): boolean {
  if ((media.visibility || "public") !== "private") return true;
  if (!user) return false;
  if (ROLE_RANK[user.role] >= ROLE_RANK.editor || Number(media.uploaded_by) === Number(user.id)) return true;
  const required = media.access_role || "subscriber";
  return !!ROLE_RANK[required] && ROLE_RANK[user.role] >= ROLE_RANK[required];
}

export function canManageMedia(user: User | null | undefined, media: Pick<Media, "uploaded_by">): boolean {
  return !!user && (ROLE_RANK[user.role] >= ROLE_RANK.editor || Number(media.uploaded_by) === Number(user.id));
}

export async function listMedia(viewer: User | null = null): Promise<Media[]> {
  const rows = (await getDb().many("SELECT * FROM media ORDER BY id DESC")) as Media[];
  return rows.filter((row) => canViewMedia(viewer, row)).map(withUrl);
}

export async function getMedia(id: number): Promise<Media | null> {
  const r = (await getDb().one("SELECT * FROM media WHERE id=$1", id)) as Media | undefined;
  return r ? withUrl(r) : null;
}

export async function createMedia(data: {
    filename: string;
    stored_name: string;
    mime: string;
    size: number;
    width?: number | null;
    height?: number | null;
    alt?: string;
    caption?: string;
    title?: string;
    uploaded_by?: number | null;
    visibility?: "public" | "private";
    access_role?: Role;
}): Promise<number> {
    const r = (await getDb().execute("INSERT INTO media (filename,stored_name,mime,size,width,height,alt,caption,title,uploaded_by,visibility,access_role,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id", data.filename, data.stored_name, data.mime, data.size, data.width ?? null, data.height ?? null, data.alt || "", data.caption || "", data.title || data.filename, data.uploaded_by ?? null, data.visibility || "public", data.access_role || "subscriber", now()));
    return Number(r.id);
}

export async function updateMedia(id: number, data: Partial<{
    alt: string;
    caption: string;
    title: string;
}>): Promise<void> {
    const fields: string[] = [];
    const values: any[] = [];
    for (const [k, v] of Object.entries(data)) {
        if (v === undefined)
            continue;
        fields.push(`${k}=$${values.length + 1}`);
        values.push(v);
    }
    if (!fields.length)
        return;
    values.push(id);
    (await getDb().execute(`UPDATE media SET ${fields.join(",")} WHERE id=$${values.length}`, ...values));
}

/**
 * Delete only the requested media row. The stored file is returned for unlinking
 * only when no other row (including a translation) still references it.
 */
export async function deleteMedia(id: number): Promise<Media | null> {
  return withTransaction(async () => {
    const db = getDb();
    const rows = await lockMediaFileGroup(id);
    const row = rows.find((item) => Number(item.id) === id);
    if (!row) return null;
    await db.execute("DELETE FROM media WHERE id=$1", id);
    const remaining = await db.one("SELECT id FROM media WHERE stored_name=$1 LIMIT 1", row.stored_name);
    return remaining ? null : row;
  });
}

// Media translations: a translated media row shares the original's stored file
// but carries its own localized title/alt/caption and its own language, linked
// by translation_id.
export async function getMediaTranslations(mediaId: number): Promise<Media[]> {
    const row = (await getDb().one("SELECT translation_id FROM media WHERE id=$1", mediaId)) as { translation_id: number } | undefined;
    if (!row) return [];
    const group = Number(row.translation_id) || mediaId;
    const rows = (await getDb().many(
        "SELECT * FROM media WHERE translation_id=$1 OR id=$1 ORDER BY id ASC",
        group,
    )) as Media[];
    return rows.map(withUrl);
}

export async function createMediaTranslation(
    mediaId: number,
    targetLang: string,
    data: { title?: string; alt?: string; caption?: string } = {},
): Promise<{ id: number } | { error: string }> {
    const language = targetLang.trim();
    if (!language) return { error: "lang is required" };
    return withTransaction(async () => {
        const db = getDb();
        const rows = await lockMediaFileGroup(mediaId);
        const source = rows.find((item) => Number(item.id) === mediaId);
        if (!source) return { error: "Media not found" };
        const group = Number(source.translation_id) || mediaId;
        const existing = await db.one(
            "SELECT id FROM media WHERE (id=$1 OR translation_id=$2) AND lang=$3",
            mediaId, group, language,
        );
        if (existing) return { error: "A translation in this language already exists" };
        const r = await db.execute(
            "INSERT INTO media (filename,stored_name,mime,size,width,height,alt,caption,title,uploaded_by,visibility,access_role,created_at,lang,translation_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id",
            source.filename, source.stored_name, source.mime, source.size, source.width, source.height,
            data.alt ?? source.alt, data.caption ?? source.caption, data.title ?? source.title,
            source.uploaded_by, source.visibility || "public", source.access_role || "subscriber", now(), language, group,
        );
        const id = Number(r.id);
        await db.execute("UPDATE media SET translation_id=$1 WHERE id=$2 OR translation_id=$2", group, mediaId);
        return { id };
    });
}

// Assign a language to a media row (and seed its group) when not set.
export async function setMediaLanguage(id: number, lang: string): Promise<void> {
    const language = lang.trim();
    if (!language) throw new Error("Language is required.");
    return withTransaction(async () => {
        const db = getDb();
        const rows = await lockMediaFileGroup(id);
        const source = rows.find((item) => Number(item.id) === id);
        if (!source) throw new Error("Media not found.");
        const group = Number(source.translation_id) || id;
        const duplicate = await db.one(
            "SELECT id FROM media WHERE id<>$1 AND (id=$2 OR translation_id=$2) AND lang=$3",
            id, group, language,
        );
        if (duplicate) throw new Error("A translation in this language already exists.");
        await db.execute("UPDATE media SET lang=$1 WHERE id=$2", language, id);
        await db.execute("UPDATE media SET translation_id=id WHERE id=$1 AND (translation_id=0 OR translation_id IS NULL)", id);
    });
}
export async function countMedia(): Promise<number> {
    return ((await getDb().one("SELECT COUNT(*) AS c FROM media")) as {
        c: number;
    }).c;
}
