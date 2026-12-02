import { getDb, now } from "./db";
import { getPost } from "./posts";
import { getTerm, updateTerm } from "./terms";
import { getLanguages, getLanguageStrings, setLanguageString, getPostTranslations, getTermTranslations } from "./languages";
import { createTranslation, createTermTranslation, authorizeTranslation, savePostTranslationUpdate } from "./translations";
import { canManage, isAdmin } from "./auth";
import { canAuthorInLanguage } from "./language-access";
import type { Block, User } from "./types";
import type { TranslationEntry, EntryKind } from "./translation-formats";

// Parsing + application of imported XLIFF/PO files, completing the
// import-export module. Parsers are deliberately forgiving: translators use
// many tools and the exact XML/PO shape varies. We recover a source/target
// pair plus a reference for each entry and match by reference where possible,
// falling back to source-text matching.

export type ImportFormat = "xliff12" | "xliff21" | "po";

export interface ParsedImport {
    sourceLang: string;
    targetLang: string;
    entries: TranslationEntry[];
}

function decodeEntities(s: string): string {
    return s
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&amp;/g, "&");
}

function tag(block: string, name: string): string {
    const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block);
    return m ? decodeEntities(m[1]) : "";
}

function attr(block: string, name: string): string {
    const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(block);
    return m ? decodeEntities(m[1]) : "";
}

const IMPORT_META_KEYS = new Set(["seo_title", "seo_description"]);
const IMPORT_TEXT_KEYS = new Set(["text", "alt", "caption", "citation", "html", "title", "label", "placeholder"]);
const UNSAFE_PATH_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function validObjectId(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

function kindFromRef(ref: string): { kind: EntryKind; objectId: number; field: string } | null {
    const post = /^post_(\d+)\|([^|]*)(?:\|(.*))?$/.exec(ref);
    if (post) {
        const objectId = Number(post[1]);
        if (!validObjectId(objectId)) return null;
        const part = post[2];
        const rest = post[3] || "";
        if (part === "post_title") return { kind: "post_title", objectId, field: "title" };
        if (part === "post_excerpt") return { kind: "post_excerpt", objectId, field: "excerpt" };
        if (part === "block" && rest && !rest.split(".").some((p) => UNSAFE_PATH_KEYS.has(p))) return { kind: "post_block", objectId, field: rest };
        if (part === "meta" && IMPORT_META_KEYS.has(rest)) return { kind: "post_meta", objectId, field: rest };
    }
    const term = /^term_(\d+)\|(term_name|term_description)$/.exec(ref);
    if (term) {
        const objectId = Number(term[1]);
        if (!validObjectId(objectId)) return null;
        return { kind: term[2] as EntryKind, objectId, field: term[2] === "term_name" ? "name" : "description" };
    }
    const str = /^string\|([^|]*)\|(.*)$/.exec(ref);
    if (str) return { kind: "string", objectId: 0, field: str[1] };
    return null;
}

export function parseXliff(xml: string): ParsedImport {
    const src = attr(xml.match(/<xliff[^>]*>/i)?.[0] || "", "srcLang") ||
        attr(xml.match(/<xliff[^>]*>/i)?.[0] || "", "source-language") ||
        attr(xml.match(/<file[^>]*>/i)?.[0] || "", "source-language") || "";
    const tgt = attr(xml.match(/<xliff[^>]*>/i)?.[0] || "", "trgLang") ||
        attr(xml.match(/<file[^>]*>/i)?.[0] || "", "target-language") || "";

    const entries: TranslationEntry[] = [];
    const unitRe = /<(?:trans-unit|unit)\b[\s\S]*?<\/(?:trans-unit|unit)>/gi;
    let m: RegExpExecArray | null;
    while ((m = unitRe.exec(xml))) {
        const block = m[0];
        const ref = attr(block, "resname") || attr(block, "name") || "";
        const source = tag(block, "source");
        const target = tag(block, "target");
        const note = tag(block, "note");
        if (!target.trim()) continue;
        const k = kindFromRef(ref);
        if (!k) continue;
        entries.push({ ref, ...k, source, target, comment: note || undefined });
    }
    return { sourceLang: src, targetLang: tgt, entries };
}

export function parsePo(text: string): ParsedImport {
    const entries: TranslationEntry[] = [];
    let sourceLang = "";
    let targetLang = "";
    // Headers live in the first msgid ""/msgstr "" pair.
    const headerMatch = /msgid ""\s*\n((?:"[^"]*"\s*\n)+)/.exec(text);
    if (headerMatch) {
        const body = headerMatch[1];
        const lang = /"Language:\s*([^\\"]+)/.exec(body)?.[1]?.trim();
        const srcLang = /"X-Source-Language:\s*([^\\"]+)/.exec(body)?.[1]?.trim();
        if (lang) targetLang = lang;
        if (srcLang) sourceLang = srcLang;
    }
    // Blocks separated by blank lines.
    const blocks = text.split(/\n\s*\n/);
    for (const block of blocks) {
        const ctx = /msgctxt\s+"((?:[^"\\]|\\.)*)"/.exec(block)?.[1];
        const msgid = /msgid\s+"((?:[^"\\]|\\.)*)"/.exec(block)?.[1];
        const msgstr = /msgstr\s+"((?:[^"\\]|\\.)*)"/.exec(block)?.[1];
        if (msgid === undefined || msgstr === undefined) continue;
        if (msgid === "" && msgstr === "") continue; // header
        const unescape = (s: string) => s.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
        const ref = ctx ? unescape(ctx) : "";
        const k = kindFromRef(ref);
        if (!k) continue;
        const target = unescape(msgstr);
        if (!target.trim()) continue;
        entries.push({ ref, ...k, source: unescape(msgid), target });
    }
    return { sourceLang, targetLang, entries };
}

// Normalize a locale ("fa_IR", "fa-IR", "fa") down to a language slug.
function toSlug(locale: string): string {
    return (locale || "").split(/[_-]/)[0].toLowerCase();
}

export interface ImportResult {
    applied: number;
    skipped: number;
    errors: string[];
}

// The reference identifies the SOURCE object; translated strings belong on the
// target-language sibling. Find that sibling, creating a draft copy of the
// source when none exists yet. Returns the id to write to.
async function resolvePostTarget(sourceId: number, targetLang: string, user: User): Promise<number | null> {
    const siblings = await getPostTranslations(sourceId);
    const existing = siblings.find((s) => s.lang === targetLang);
    if (existing) return existing.id;
    const created = await createTranslation(sourceId, targetLang, user, { copyContent: false, copyMeta: true });
    if ("id" in created) return created.id;
    return null;
}

// Apply parsed entries to the database. When targetLang is given it overrides
// the file header. Entries with no matching object are skipped.
export async function applyImport(parsed: ParsedImport, overrideTarget: string | undefined, user: User): Promise<ImportResult> {
    const result: ImportResult = { applied: 0, skipped: 0, errors: [] };
    if (!canManage(user)) throw new Error("Forbidden");
    const langs = await getLanguages(true);
    const tgtSlug = toSlug(overrideTarget || parsed.targetLang);
    const target = langs.find((l) => l.slug === tgtSlug);
    if (!target) {
        result.errors.push(`Unknown target language "${overrideTarget || parsed.targetLang}".`);
        return result;
    }
    if (!await canAuthorInLanguage(user.id, isAdmin(user), target.slug)) throw new Error("Forbidden");

    // Group post/term edits so each object is written once.
    const postEdits = new Map<number, { title?: string; excerpt?: string; blocks?: Array<{ path: string; value: string }>; meta?: Record<string, string> }>();
    const termEdits = new Map<number, { name?: string; description?: string }>();

    for (const e of parsed.entries) {
        try {
            if (e.kind === "string") {
                await setLanguageString(target.id, e.source, e.target, e.field);
                result.applied++;
                continue;
            }
            if (e.kind === "post_title" || e.kind === "post_excerpt" || e.kind === "post_block" || e.kind === "post_meta") {
                const cur = postEdits.get(e.objectId) || {};
                if (e.kind === "post_title") cur.title = e.target;
                else if (e.kind === "post_excerpt") cur.excerpt = e.target;
                else if (e.kind === "post_block") (cur.blocks ||= []).push({ path: e.field, value: e.target });
                else if (e.kind === "post_meta") (cur.meta ||= {})[e.field] = e.target;
                postEdits.set(e.objectId, cur);
            }
            else if (e.kind === "term_name" || e.kind === "term_description") {
                const cur = termEdits.get(e.objectId) || {};
                if (e.kind === "term_name") cur.name = e.target;
                else cur.description = e.target;
                termEdits.set(e.objectId, cur);
            }
        }
        catch (err: any) {
            result.errors.push(`${e.ref}: ${err?.message || "failed"}`);
        }
    }

    for (const [sourceId, edit] of postEdits) {
        const access = await authorizeTranslation(user, sourceId, target.slug);
        if (!access.ok) { result.skipped++; result.errors.push(`post ${sourceId}: ${access.error}`); continue; }
        const source = access.source;
        // Write to the target-language sibling, never the source row.
        const targetId = await resolvePostTarget(sourceId, target.slug, user);
        if (!targetId) { result.skipped++; result.errors.push(`post ${sourceId}: could not create translation`); continue; }
        const targetPost = await getPost(targetId);
        if (!targetPost) { result.skipped++; continue; }
        const patch: any = {};
        let appliedBlocks = 0;
        if (edit.title !== undefined) patch.title = edit.title;
        if (edit.excerpt !== undefined) patch.excerpt = edit.excerpt;
        if (edit.blocks && edit.blocks.length) {
            // Prefer the target's own content; if it is still empty (a freshly
            // created sibling), seed the block skeleton from the source so the
            // imported paths resolve, then overwrite only the imported text.
            const hasContent = Array.isArray(targetPost.content) && targetPost.content.length > 0;
            const base: Block[] = hasContent
                ? JSON.parse(JSON.stringify(targetPost.content))
                : emptySkeleton(source.content || []);
            for (const b of edit.blocks) if (setBlockString(base, b.path, b.value)) appliedBlocks++;
            if (appliedBlocks) patch.content = base;
        }
        try {
            await savePostTranslationUpdate(targetPost, user, patch, edit.meta || {});
            result.applied += (edit.title !== undefined ? 1 : 0) + (edit.excerpt !== undefined ? 1 : 0) + appliedBlocks + (edit.meta ? Object.keys(edit.meta).length : 0);
        }
        catch (err: any) {
            result.errors.push(`post ${targetId}: ${err?.message || "failed"}`);
        }
    }

    for (const [sourceId, edit] of termEdits) {
        const term = await getTerm(sourceId);
        if (!term) { result.skipped++; continue; }
        // Same rule as posts: apply to the target-language term.
        let targetTermId = sourceId;
        const siblings = await getTermTranslations(sourceId);
        const sib = siblings.find((s) => s.lang === target.slug);
        if (sib) targetTermId = sib.id;
        else {
            const created = await createTermTranslation(sourceId, target.slug);
            if (!created) { result.skipped++; continue; }
            targetTermId = created;
        }
        try {
            await updateTerm(targetTermId, edit as any);
            result.applied++;
        }
        catch (err: any) {
            result.errors.push(`term ${targetTermId}: ${err?.message || "failed"}`);
        }
    }

    return result;
}

// Deep-copy the source's block structure but clear every translatable text
// value, so an imported translation can be placed into the right positions
// without carrying the source prose across.
function emptySkeleton(blocks: Block[]): Block[] {
    const clone: Block[] = JSON.parse(JSON.stringify(blocks || []));
    const TEXT_KEYS = new Set(["text", "alt", "caption", "citation", "html", "title", "label", "placeholder"]);
    const clear = (node: any) => {
        if (Array.isArray(node)) { node.forEach((v, i) => { if (typeof v === "string") node[i] = ""; else clear(v); }); return; }
        if (node && typeof node === "object") {
            for (const k of Object.keys(node)) {
                if (typeof node[k] === "string" && TEXT_KEYS.has(k)) node[k] = "";
                else if (typeof node[k] === "object" && node[k] !== null) clear(node[k]);
            }
        }
    };
    clear(clone);
    return clone;
}

function setBlockString(blocks: Block[], path: string, value: string): boolean {
    const parts = path.split(".");
    if (!parts.length || parts.some((p) => !p || UNSAFE_PATH_KEYS.has(p))) return false;
    let node: any = blocks;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (Array.isArray(node)) {
            if (!/^(0|[1-9]\d*)$/.test(part)) return false;
            const index = Number(part);
            if (index >= node.length || !Object.hasOwn(node, index)) return false;
            node = node[index];
        }
        else {
            if (!node || typeof node !== "object" || !Object.hasOwn(node, part)) return false;
            node = node[part];
        }
    }
    const last = parts[parts.length - 1];
    if (Array.isArray(node)) {
        if (!/^(0|[1-9]\d*)$/.test(last)) return false;
        const index = Number(last);
        if (index >= node.length || !Object.hasOwn(node, index) || typeof node[index] !== "string") return false;
        node[index] = value;
    }
    else {
        if (!node || typeof node !== "object" || !IMPORT_TEXT_KEYS.has(last) || !Object.hasOwn(node, last) || typeof node[last] !== "string") return false;
        node[last] = value;
    }
    return true;
}

export function parseFile(filename: string, content: string): { format: ImportFormat; parsed: ParsedImport } {
    const lower = filename.toLowerCase();
    if (lower.endsWith(".po") || lower.endsWith(".pot")) {
        return { format: "po", parsed: parsePo(content) };
    }
    // Default to XLIFF; detect 2.x by namespace/version.
    const is21 = /urn:oasis:names:tc:xliff:document:2\.0/.test(content) || /version\s*=\s*"2\./i.test(content);
    return { format: is21 ? "xliff21" : "xliff12", parsed: parseXliff(content) };
}
