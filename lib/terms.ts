import { getDb, withTransaction } from "./db";
import { slugify } from "./format";
import { getDefaultLanguage } from "./languages";
import { recordDiscoverySlugRedirect } from "./discovery/redirects/history";
import type { Term } from "./types";
async function withCount(t: Term): Promise<Term> {
    const c = ((await getDb().one("SELECT COUNT(*) AS c FROM term_relationships tr JOIN posts p ON p.id=tr.post_id WHERE tr.term_id=$1 AND p.status='publish'", t.id)) as {
        c: number;
    }).c;
    return { ...t, count: c };
}
export async function listTerms(taxonomy: "category" | "tag", lang?: string): Promise<Term[]> {
    const rows = (lang
        ? await getDb().many("SELECT * FROM terms WHERE taxonomy=$1 AND lang=$2 ORDER BY name ASC", taxonomy, lang)
        : await getDb().many("SELECT * FROM terms WHERE taxonomy=$1 ORDER BY name ASC", taxonomy)) as Term[];
    return (await Promise.all(rows.map(withCount)));
}
export async function getTerm(id: number): Promise<Term | null> {
    const r = (await getDb().one("SELECT * FROM terms WHERE id=$1", id)) as Term | undefined;
    return r ? (await withCount(r)) : null;
}
export async function getTermBySlug(taxonomy: string, slug: string, lang?: string): Promise<Term | null> {
    const r = (lang
        ? await getDb().one("SELECT * FROM terms WHERE taxonomy=$1 AND slug=$2 AND lang=$3", taxonomy, slug, lang)
        : await getDb().one("SELECT * FROM terms WHERE taxonomy=$1 AND slug=$2", taxonomy, slug)) as Term | undefined;
    return r ? (await withCount(r)) : null;
}
export async function findTermByName(taxonomy: string, name: string, lang?: string): Promise<Term | null> {
    const r = (await getDb().one("SELECT * FROM terms WHERE taxonomy=$1 AND lang=$2 AND LOWER(TRIM(name))=LOWER(TRIM($3))", taxonomy, lang || "", name)) as Term | undefined;
    return r ? (await withCount(r)) : null;
}
export async function createTerm(data: {
    taxonomy: "category" | "tag";
    name: string;
    slug?: string;
    description?: string;
    parent_id?: number;
    lang?: string;
    translation_id?: number;
}): Promise<number> {
    const db = getDb();
    const lang = data.lang || "";
    let slug = data.slug?.trim() ? slugify(data.slug) : slugify(data.name);
    const exists = (await db.one("SELECT id FROM terms WHERE taxonomy=$1 AND slug=$2 AND lang=$3", data.taxonomy, slug, lang));
    if (exists)
        slug = `${slug}-${Date.now().toString().slice(-4)}`;
    const r = (await db.execute("INSERT INTO terms (taxonomy,name,slug,description,parent_id,lang,translation_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", data.taxonomy, data.name, slug, data.description || "", data.parent_id || 0, lang, data.translation_id || 0));
    const id = Number(r.id);
    if (!data.translation_id)
        await db.execute("UPDATE terms SET translation_id=$1 WHERE id=$1", id);
    return id;
}
export async function updateTerm(id: number, data: Partial<{
    name: string;
    slug: string;
    description: string;
    parent_id: number;
    lang: string;
}>): Promise<void> {
    return withTransaction(async () => {
        const db = getDb();
        const existing = (await db.one("SELECT taxonomy,slug,lang FROM terms WHERE id=$1", id)) as Pick<Term, "taxonomy" | "slug" | "lang"> | undefined;
        if (!existing) return;
        const fields: string[] = [];
        const values: any[] = [];
        const editable = new Set(["name", "slug", "description", "parent_id", "lang"]);
        for (const [k, v] of Object.entries(data)) {
            if (v === undefined || !editable.has(k))
                continue;
            fields.push(`${k}=$${values.length + 1}`);
            values.push(k === "slug" ? slugify(String(v)) : v);
        }
        if (!fields.length)
            return;
        values.push(id);
        (await db.execute(`UPDATE terms SET ${fields.join(",")} WHERE id=$${values.length}`, ...values));
        const newSlug = data.slug === undefined ? existing.slug : slugify(String(data.slug));
        if (newSlug === existing.slug || (existing.taxonomy !== "category" && existing.taxonomy !== "tag")) return;
        const fallbackLang = (await getDefaultLanguage())?.slug || "en";
        const oldLang = existing.lang || fallbackLang;
        const newLang = data.lang || existing.lang || fallbackLang;
        await recordDiscoverySlugRedirect(
            "term", existing.slug, newSlug, oldLang,
            (slug) => existing.taxonomy === "tag" ? `/labels/${slug}` : `/topics/${slug}`,
            newLang,
        );
    });
}
export async function deleteTerm(id: number): Promise<void> {
    return withTransaction(async () => {
        const db = getDb();
        (await db.execute("DELETE FROM terms WHERE id=$1", id));
        (await db.execute("DELETE FROM term_relationships WHERE term_id=$1", id));
    });
}
