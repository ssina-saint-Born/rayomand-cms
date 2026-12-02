import { getDb, now, withTransaction } from "./db";
import { getOption, setOption } from "./options";
import { slugify } from "./format";
import type { User } from "./types";
import { canViewEntity, getEntityAccessContext } from "./modeling/access";

export interface Language {
    id: number;
    name: string;
    slug: string;
    locale: string;
    is_rtl: number;
    flag_code: string;
    position: number;
    active: number;
    created_at: string;
}

// Regional-indicator emoji for a two-letter country code, so no flag image
// assets are needed. Unknown/empty codes fall back to a globe.
export function flagEmoji(code: string): string {
    const cc = (code || "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return "🌐";
    return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

export const DEFAULT_LANGUAGE_FALLBACK = "en";

// Build a URL for a path in a given content language, honoring hide_default.
export function localizedPath(path: string, lang: string, defaultLang: string, hideDefault: boolean): string {
    const clean = path.startsWith("/") ? path : `/${path}`;
    if (hideDefault && lang === defaultLang) return clean;
    if (clean === "/") return `/${lang}`;
    return `/${lang}${clean}`;
}

// Cached per process; invalidated on any language mutation.
let cache: Language[] | null = null;
let backfilledLanguage: string | null = null;
/** Clear the process-local language cache after a committed configuration sync. */
export function invalidateLanguageCache(): void {
    cache = null;
}
function invalidate(): void {
    invalidateLanguageCache();
}

export async function getLanguages(activeOnly = true): Promise<Language[]> {
    if (cache) return activeOnly ? cache.filter((l) => l.active) : cache;
    const rows = (await getDb().many(
        "SELECT * FROM languages ORDER BY position ASC, id ASC",
    )) as Language[];
    cache = rows.map((r) => ({ ...r, is_rtl: Number(r.is_rtl), active: Number(r.active), position: Number(r.position) }));
    return activeOnly ? cache.filter((l) => l.active) : cache;
}

export async function getLanguage(slug: string): Promise<Language | null> {
    if (!slug) return null;
    const all = await getLanguages(false);
    return all.find((l) => l.slug === slug) || null;
}

export async function getDefaultLanguage(): Promise<Language | null> {
    const slug = await getOption("default_language", "");
    const all = await getLanguages(false);
    if (slug) {
        const found = all.find((l) => l.slug === slug);
        if (found) return found;
    }
    return all[0] || null;
}

export interface LanguageInput {
    name: string;
    slug: string;
    locale?: string;
    is_rtl?: boolean | number;
    flag_code?: string;
    position?: number;
    active?: boolean | number;
}

// Seeds a default language the first time the site is used and backfills the
// language of every existing row, so enabling multilingual support never
// leaves legacy content orphaned.
export async function ensureDefaultLanguage(): Promise<Language | null> {
    const existing = await getLanguages(false);
    if (existing.length) {
        const current = await getDefaultLanguage();
        if (current) {
            if (backfilledLanguage !== current.slug) await backfill(current.slug);
            return current;
        }
        return existing[0];
    }
    const created = await createLanguage({
        name: "English",
        slug: "en",
        locale: "en_US",
        is_rtl: false,
        flag_code: "us",
        position: 0,
    });
    await setOption("default_language", created.slug);
    await backfill(created.slug);
    return created;
}

// Existing rows predate the language columns; stamp them with the default so
// they appear in that language's archives instead of vanishing.
async function backfill(slug: string): Promise<void> {
    const db = getDb();
    await db.execute("UPDATE posts SET lang=$1 WHERE lang=''", slug);
    await db.execute("UPDATE terms SET lang=$1 WHERE lang=''", slug);
    await db.execute("UPDATE media SET lang=$1 WHERE lang=''", slug);
    backfilledLanguage = slug;
}

export async function createLanguage(input: LanguageInput): Promise<Language> {
    const db = getDb();
    let slug = slugify(input.slug || input.name);
    if (!/^[a-z]{2,3}$/.test(slug)) slug = (slug || "xx").slice(0, 2).padEnd(2, "x");
    const clash = (await db.one("SELECT id FROM languages WHERE slug=$1", slug)) as { id: number } | undefined;
    if (clash) slug = `${slug}${Date.now().toString().slice(-2)}`;
    const pos = input.position ?? ((await db.one("SELECT COALESCE(MAX(position),-1)+1 AS p FROM languages")) as { p: number }).p;
    const r = (await db.execute(
        "INSERT INTO languages (name,slug,locale,is_rtl,flag_code,position,active,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        input.name, slug, input.locale || `${slug}_${slug.toUpperCase()}`,
        input.is_rtl ? 1 : 0, (input.flag_code || "").toLowerCase(), pos,
        input.active === undefined || input.active === true || input.active === 1 ? 1 : 0, now(),
    ));
    invalidate();
    return (await getLanguage(slug))!;
}

export async function updateLanguage(id: number, input: Partial<LanguageInput>): Promise<void> {
    const db = getDb();
    const fields: string[] = [];
    const values: any[] = [];
    const push = (col: string, val: any) => { fields.push(`${col}=$${values.length + 1}`); values.push(val); };
    if (input.name !== undefined) push("name", input.name);
    if (input.slug !== undefined) {
        const slug = slugify(input.slug);
        if (/^[a-z]{2,3}$/.test(slug)) push("slug", slug);
    }
    if (input.locale !== undefined) push("locale", input.locale);
    if (input.is_rtl !== undefined) push("is_rtl", input.is_rtl ? 1 : 0);
    if (input.flag_code !== undefined) push("flag_code", String(input.flag_code).toLowerCase());
    if (input.position !== undefined) push("position", input.position);
    if (input.active !== undefined) push("active", input.active ? 1 : 0);
    if (!fields.length) return;
    values.push(id);
    await db.execute(`UPDATE languages SET ${fields.join(",")} WHERE id=$${values.length}`, ...values);
    invalidate();
}

// Removing a language keeps its content but moves it to the default language
// so nothing becomes unreachable. The default language itself cannot be removed.
export async function deleteLanguage(id: number): Promise<{ ok: boolean; reason?: string }> {
    const all = await getLanguages(false);
    const lang = all.find((l) => l.id === id);
    if (!lang) return { ok: false, reason: "Not found" };
    if (all.length <= 1) return { ok: false, reason: "Cannot delete the only language" };
    const def = await getDefaultLanguage();
    if (def && def.id === id) return { ok: false, reason: "Cannot delete the default language" };
    return withTransaction(async () => {
        const db = getDb();
        await db.execute("UPDATE posts SET lang=$1 WHERE lang=$2", def?.slug || "", lang.slug);
        await db.execute("UPDATE terms SET lang=$1 WHERE lang=$2", def?.slug || "", lang.slug);
        await db.execute("UPDATE media SET lang=$1 WHERE lang=$2", def?.slug || "", lang.slug);
        await db.execute("DELETE FROM language_strings WHERE language_id=$1", id);
        await db.execute("DELETE FROM languages WHERE id=$1", id);
        invalidate();
        return { ok: true };
    });
}

// --- Translation groups -------------------------------------------------
// Every translatable row stores a `translation_id` shared by all translations
// of the same logical object. A row that is its own group starts with
// translation_id = id.

export interface TranslationSibling {
    id: number;
    lang: string;
    title: string;
    slug: string;
    status: string;
    translation_id: number;
    author_id?: number;
}

export async function getPostTranslations(postId: number, viewer?: User | null): Promise<TranslationSibling[]> {
    const db = getDb();
    const self = (await db.one("SELECT translation_id FROM posts WHERE id=$1", postId)) as { translation_id: number } | undefined;
    if (!self) return [];
    const group = Number(self.translation_id) || postId;
    const rows = (await db.many(
        "SELECT id,lang,title,slug,status,translation_id,author_id FROM posts WHERE translation_id=$1 ORDER BY lang ASC",
        group,
    )) as TranslationSibling[];
    if (viewer === undefined) return rows;
    const readable = await Promise.all(rows.map(async (row) => {
        const context = await getEntityAccessContext("posts", Number(row.id));
        return context.row && canViewEntity(viewer, context) ? row : null;
    }));
    return readable.filter((row): row is TranslationSibling => row !== null);
}

export async function getPostTranslation(postId: number, lang: string): Promise<TranslationSibling | null> {
    const rows = await getPostTranslations(postId);
    return rows.find((r) => r.lang === lang) || null;
}

export async function getTermTranslations(termId: number): Promise<TranslationSibling[]> {
    const db = getDb();
    const self = (await db.one("SELECT translation_id FROM terms WHERE id=$1", termId)) as { translation_id: number } | undefined;
    if (!self) return [];
    const group = Number(self.translation_id) || termId;
    return (await db.many(
        "SELECT id,lang,name AS title,slug,translation_id FROM terms WHERE translation_id=$1 ORDER BY lang ASC",
        group,
    )) as TranslationSibling[];
}

// Join two already-existing rows into one translation group. The lowest id
// becomes the canonical group id so the link is stable.
export async function linkPostTranslations(a: number, b: number): Promise<void> {
    const db = getDb();
    const ra = (await db.one("SELECT translation_id FROM posts WHERE id=$1", a)) as { translation_id: number } | undefined;
    const rb = (await db.one("SELECT translation_id FROM posts WHERE id=$1", b)) as { translation_id: number } | undefined;
    if (!ra || !rb) return;
    const group = Math.min(Number(ra.translation_id) || a, Number(rb.translation_id) || b);
    await db.execute("UPDATE posts SET translation_id=$1 WHERE translation_id=$2 OR translation_id=$3 OR id=$4 OR id=$5",
        group, Number(ra.translation_id) || a, Number(rb.translation_id) || b, a, b);
}

export async function setPostLanguage(id: number, lang: string): Promise<void> {
    await getDb().execute("UPDATE posts SET lang=$1 WHERE id=$2", lang, id);
}

// --- Per-language UI strings --------------------------------------------
// The site's own source strings can be translated per language without
// touching code.

export interface LanguageString {
    id: number;
    language_id: number;
    context: string;
    source: string;
    translation: string;
}

export async function getLanguageStrings(languageId: number): Promise<LanguageString[]> {
    return (await getDb().many(
        "SELECT * FROM language_strings WHERE language_id=$1 ORDER BY source ASC",
        languageId,
    )) as LanguageString[];
}

export async function setLanguageString(languageId: number, source: string, translation: string, context = ""): Promise<void> {
    const db = getDb();
    if (!translation.trim()) {
        await db.execute("DELETE FROM language_strings WHERE language_id=$1 AND context=$2 AND source=$3", languageId, context, source);
        return;
    }
    await db.execute(
        `INSERT INTO language_strings (language_id,context,source,translation) VALUES ($1,$2,$3,$4)
         ON CONFLICT (language_id,context,source) DO UPDATE SET translation=EXCLUDED.translation`,
        languageId, context, source, translation,
    );
}

export async function getLanguageStringMap(languageId: number): Promise<Record<string, string>> {
    const rows = await getLanguageStrings(languageId);
    const out: Record<string, string> = {};
    for (const r of rows) out[r.source] = r.translation;
    return out;
}

// --- Switcher / hreflang helpers ----------------------------------------
// Build the URL for one language of a post, linking to its translation when
// one exists and falling back to that language's home page when it does not.

export interface LanguageLink {
    slug: string;
    name: string;
    flag: string;
    is_rtl: boolean;
    url: string;
    current: boolean;
    has_translation: boolean;
}

// `pathFor` maps a language slug to the path to use for that language, so the
// caller controls the route shape (/read/{slug}, /topics/{slug}, /). The
// default language path is unprefixed when hide_default is on.
export async function buildLanguageLinks(opts: {
    currentLang: string;
    defaultLang: string;
    hideDefault: boolean;
    // Per-language path, or null when this language has no translation.
    pathFor: (lang: string) => string | null;
}): Promise<LanguageLink[]> {
    const langs = await getLanguages(true);
    const links: LanguageLink[] = [];
    for (const l of langs) {
        const own = opts.pathFor(l.slug);
        const has = !!own;
        const path = own ?? "/";
        const url = localizedPath(path, l.slug, opts.defaultLang, opts.hideDefault);
        links.push({
            slug: l.slug,
            name: l.name,
            flag: flagEmoji(l.flag_code),
            is_rtl: Number(l.is_rtl) === 1,
            url,
            current: l.slug === opts.currentLang,
            has_translation: has,
        });
    }
    return links;
}

// hreflang map for the <head>: only languages that actually have this page,
// plus x-default pointing at the default language when it exists.
export async function hreflangFor(opts: {
    defaultLang: string;
    hideDefault: boolean;
    pathFor: (lang: string) => string | null;
}): Promise<Record<string, string>> {
    const langs = await getLanguages(true);
    const map: Record<string, string> = {};
    for (const l of langs) {
        const own = opts.pathFor(l.slug);
        if (!own) continue;
        map[l.slug] = localizedPath(own, l.slug, opts.defaultLang, opts.hideDefault);
    }
    if (map[opts.defaultLang]) map["x-default"] = map[opts.defaultLang];
    return map;
}

// Everything a page needs to build language-correct links, resolved once.
export interface UrlContext {
    lang: string;
    defaultLang: string;
    hideDefault: boolean;
    // Prefix an app path (/read/x, /topics/y) for the current language.
    href: (path: string) => string;
}

export async function getUrlContext(currentLang: string): Promise<UrlContext> {
    const def = await getDefaultLanguage();
    const defaultLang = def?.slug || DEFAULT_LANGUAGE_FALLBACK;
    const hideDefault = (await getOption("hide_default", "1")) !== "0";
    // Translated URL slugs: rewrite the structural first segment (topics,
    // labels, …) for this language so links point at the localized route,
    // e.g. /fa/دسته/…
    let slugMap: Record<string, string> = {};
    try {
        const { getSlugTranslationMap } = await import("./slug-translations");
        slugMap = await getSlugTranslationMap(currentLang);
    } catch { /* table may not exist yet */ }
    const { applySlugMap } = await import("./slug-translations");
    return {
        lang: currentLang,
        defaultLang,
        hideDefault,
        href: (path: string) => localizedPath(applySlugMap(path, slugMap), currentLang, defaultLang, hideDefault),
    };
}

// Resolve switcher links for an arbitrary current path. Single posts and pages
// switch to their actual translation (its own slug); archives and other pages
// switch to the same path in the target language. Missing translations fall
// back to the target language's home page.
export async function switcherLinksForPath(currentLang: string, path: string, viewer?: User | null): Promise<LanguageLink[]> {
    const def = await getDefaultLanguage();
    const defaultLang = def?.slug || DEFAULT_LANGUAGE_FALLBACK;
    const hideDefault = (await getOption("hide_default", "1")) !== "0";

    const single = /^\/read\/([^/?#]+)/.exec(path);
    let siblingByLang: Record<string, string> = {};
    if (single) {
        const slug = decodeURIComponent(single[1]);
        const db = getDb();
        const row = (await db.one("SELECT id,translation_id FROM posts WHERE slug=$1 AND status='publish' ORDER BY lang ASC LIMIT 1", slug)) as { id: number; translation_id: number } | undefined;
        if (row) {
            const group = Number(row.translation_id) || 0;
            if (group) {
                const sibs = (await getPostTranslations(Number(row.id), viewer)).filter((s) => s.status === "publish");
                for (const s of sibs) siblingByLang[s.lang] = `/read/${s.slug}`;
            }
        }
    }

    return buildLanguageLinks({
        currentLang,
        defaultLang,
        hideDefault,
        pathFor: (lang) => {
            if (single) return siblingByLang[lang] || null;
            return path;
        },
    });
}
