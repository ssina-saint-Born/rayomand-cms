import { getDb, now } from "./db";
import { getLanguages } from "./languages";

// Translated URL slugs store one translation per structural slug ("category",
// "tag", "author", …) per language and rewrite front-end permalinks to use it.
// The app applies this to its own route segments so, for example, /fa/topics/…
// can read /fa/دسته/… while the canonical route keeps working.

export interface SlugTranslation {
    language_id: number;
    kind: string;
    source: string;
    translation: string;
}

// The structural slugs the CMS exposes. Owners can translate any of these.
export const TRANSLATABLE_KINDS: Array<{ kind: string; label: string; source: string }> = [
    { kind: "route", label: "Topics (category archive)", source: "topics" },
    { kind: "route", label: "Labels (tag archive)", source: "labels" },
    { kind: "route", label: "Read (single article)", source: "read" },
    { kind: "route", label: "Creators (author archive)", source: "creators" },
    { kind: "route", label: "Search", source: "search" },
    { kind: "route", label: "Shop", source: "shop" },
];

export async function listSlugTranslations(languageId?: number): Promise<SlugTranslation[]> {
    const rows = (languageId
        ? await getDb().many("SELECT * FROM slug_translations WHERE language_id=$1", languageId)
        : await getDb().many("SELECT * FROM slug_translations ORDER BY language_id ASC, kind ASC, source ASC")) as SlugTranslation[];
    return rows;
}

export async function setSlugTranslation(languageId: number, kind: string, source: string, translation: string): Promise<void> {
    const clean = sanitizeSlugTranslation(translation);
    if (!clean) {
        await getDb().execute("DELETE FROM slug_translations WHERE language_id=$1 AND kind=$2 AND source=$3", languageId, kind, source);
        return;
    }
    await getDb().execute(
        `INSERT INTO slug_translations (language_id,kind,source,translation) VALUES ($1,$2,$3,$4)
         ON CONFLICT (language_id,kind,source) DO UPDATE SET translation=EXCLUDED.translation`,
        languageId, kind, source, clean,
    );
}

// Slug sanitization strips characters that would break a path segment and
// collapses repeated slashes.
export function sanitizeSlugTranslation(value: string): string {
    let s = (value || "").trim();
    s = s.replace(/[\/\\?#[\]$'()*+ %]/g, "");
    return s;
}

// For a language, build a source→translation map for route segments. Used by
// the public layout to translate generated links.
export async function getSlugTranslationMap(langSlug: string): Promise<Record<string, string>> {
    const langs = await getLanguages(false);
    const lang = langs.find((l) => l.slug === langSlug);
    if (!lang) return {};
    const rows = await listSlugTranslations(lang.id);
    const map: Record<string, string> = {};
    for (const r of rows) map[r.source] = r.translation;
    return map;
}

// Rewrite the leading structural segment of a path using the language map.
// "/topics/news" with {topics:"دسته"} becomes "/دسته/news". Only the first
// segment is touched, matching how these routes are structured.
export function applySlugMap(path: string, map: Record<string, string>): string {
    if (!path || !Object.keys(map).length) return path;
    const parts = path.split("/").filter(Boolean);
    if (!parts.length) return path;
    const head = parts[0];
    if (map[head]) parts[0] = map[head];
    return "/" + parts.join("/");
}

// Reverse a translated segment back to its canonical source, so an incoming
// request in a translated route resolves. "/دسته/news" → "/topics/news".
export function reverseSlugMap(path: string, map: Record<string, string>): string {
    if (!path) return path;
    const reverse: Record<string, string> = {};
    for (const [src, tr] of Object.entries(map)) reverse[tr] = src;
    const parts = path.split("/").filter(Boolean);
    if (!parts.length) return path;
    if (reverse[parts[0]]) parts[0] = reverse[parts[0]];
    return "/" + parts.join("/");
}
