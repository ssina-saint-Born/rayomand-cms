import { getDb } from "./db";
import { getLanguages } from "./languages";

// Locale fallback and language capabilities share this module because both
// answer "which languages may this user touch, and in what order do we fall
// back":
//
//   * locale-fallback — a language lists fallback languages; a missing UI
//     string is looked up in each in turn before showing the source text.
//   * Capabilities    — a translator may be restricted to a set of languages,
//     so the studio only offers those for authoring.

// --- Locale fallback ------------------------------------------------------

export async function getFallbacks(languageId: number): Promise<string[]> {
    const rows = (await getDb().many(
        "SELECT fallback_slug FROM language_fallbacks WHERE language_id=$1 ORDER BY position ASC",
        languageId,
    )) as { fallback_slug: string }[];
    return rows.map((r) => r.fallback_slug);
}

export async function setFallbacks(languageId: number, slugs: string[]): Promise<void> {
    const db = getDb();
    await db.execute("DELETE FROM language_fallbacks WHERE language_id=$1", languageId);
    let pos = 0;
    for (const slug of slugs) {
        const clean = (slug || "").trim();
        if (!clean) continue;
        await db.execute(
            "INSERT INTO language_fallbacks (language_id,fallback_slug,position) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
            languageId, clean, pos++,
        );
    }
}

// Resolve a string through a language's fallback chain. Returns the first
// non-empty translation found, else the source text itself.
export function resolveWithFallback(
    source: string,
    chainMaps: Array<Record<string, string>>,
): string {
    for (const map of chainMaps) {
        if (map && map[source] && map[source].trim()) return map[source];
    }
    return source;
}

// --- Per-language capabilities -------------------------------------------

export interface UserLanguageScope {
    language_slug: string;
    can_translate: number;
}

export async function getUserLanguageScope(userId: number): Promise<UserLanguageScope[]> {
    return (await getDb().many(
        "SELECT language_slug, can_translate FROM user_languages WHERE user_id=$1 ORDER BY language_slug ASC",
        userId,
    )) as UserLanguageScope[];
}

export async function setUserLanguageScope(userId: number, scope: UserLanguageScope[]): Promise<void> {
    const db = getDb();
    await db.execute("DELETE FROM user_languages WHERE user_id=$1", userId);
    for (const s of scope) {
        await db.execute(
            "INSERT INTO user_languages (user_id,language_slug,can_translate) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
            userId, s.language_slug, s.can_translate ? 1 : 0,
        );
    }
}

// The languages a user may author in. No scope rows means "all languages",
// which keeps existing admins unrestricted. Only translators/editors are ever
// scoped; admins always see everything.
export async function getAllowedLanguages(userId: number, isAdmin: boolean): Promise<string[] | null> {
    if (isAdmin) return null;
    const scope = await getUserLanguageScope(userId);
    if (!scope.length) return null;
    return scope.filter((s) => s.can_translate).map((s) => s.language_slug);
}

export async function canAuthorInLanguage(userId: number, isAdmin: boolean, langSlug: string): Promise<boolean> {
    const allowed = await getAllowedLanguages(userId, isAdmin);
    if (allowed === null) return true;
    return allowed.includes(langSlug);
}

// Validate that a fallback slug refers to a real language and is not the
// language itself, returning the cleaned list.
export async function sanitizeFallbacks(selfSlug: string, slugs: string[]): Promise<string[]> {
    const langs = await getLanguages(false);
    const valid = new Set(langs.map((l) => l.slug));
    const out: string[] = [];
    for (const s of slugs) {
        const clean = (s || "").trim();
        if (!clean || clean === selfSlug || !valid.has(clean)) continue;
        if (!out.includes(clean)) out.push(clean);
    }
    return out;
}
