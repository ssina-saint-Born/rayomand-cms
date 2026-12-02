import { getDb, now } from "./db";
import { getPost, updatePost } from "./posts";
import { getPostMeta, setMetaBatch } from "./postmeta";
import { getTerm, updateTerm } from "./terms";
import { getLanguages, getDefaultLanguage, getPostTranslations, getTermTranslations, getLanguageStrings, setLanguageString } from "./languages";
import type { Block } from "./types";

// Import/export of translations in XLIFF and PO. An export walks a set of
// objects (posts, terms, UI strings) and writes their source strings plus any
// existing translation, so a translator can work offline. An import reads a
// translated file back and applies the target strings to the matching objects.
//
// The on-the-wire identity of each entry is its "reference": a stable string
// like `post_12|post_title` that survives export → edit → import.

export type EntryKind = "post_title" | "post_excerpt" | "post_block" | "post_meta" | "term_name" | "term_description" | "string";

export interface TranslationEntry {
    // Stable reference used to match entries on import.
    ref: string;
    kind: EntryKind;
    objectId: number;
    // Block index, meta key, or string context, depending on kind.
    field: string;
    source: string;
    target: string;
    // Optional translator note.
    comment?: string;
}

export type ExportFormat = "xliff12" | "xliff21" | "po";

const TEXT_KEYS = new Set(["text", "alt", "caption", "citation", "html", "title", "label", "placeholder"]);

function collectBlockStrings(blocks: Block[]): Array<{ path: string; value: string }> {
    const out: Array<{ path: string; value: string }> = [];
    const walk = (node: any, path: string) => {
        if (Array.isArray(node)) {
            node.forEach((item, i) => {
                if (typeof item === "string" && item.trim()) out.push({ path: `${path}.${i}`, value: item });
                else if (typeof item === "object" && item !== null) walk(item, `${path}.${i}`);
            });
            return;
        }
        if (node && typeof node === "object") {
            for (const key of Object.keys(node)) {
                const val = node[key];
                if (typeof val === "string" && TEXT_KEYS.has(key) && val.trim()) out.push({ path: `${path}.${key}`, value: val });
                else if (typeof val === "object" && val !== null) walk(val, `${path}.${key}`);
            }
        }
    };
    (blocks || []).forEach((b, i) => walk(b, String(i)));
    return out;
}

export interface ExportOptions {
    objectIds?: number[]; // limit to these post/term ids
    includePosts?: boolean;
    includeTerms?: boolean;
    includeStrings?: boolean;
}

// Gather every translatable entry for one source→target language pair.
export async function collectEntries(
    sourceLang: string,
    targetLang: string,
    opts: ExportOptions = {},
): Promise<TranslationEntry[]> {
    const db = getDb();
    const entries: TranslationEntry[] = [];
    const idFilter = opts.objectIds && opts.objectIds.length
        ? new Set(opts.objectIds)
        : null;

    if (opts.includePosts !== false) {
        const rows = (await db.many(
            "SELECT * FROM posts WHERE lang=$1 AND status<>'trash' ORDER BY id ASC",
            sourceLang,
        )) as any[];
        for (const row of rows) {
            if (idFilter && !idFilter.has(Number(row.id))) continue;
            const id = Number(row.id);
            const siblings = await getPostTranslations(id);
            const tgt = siblings.find((s) => s.lang === targetLang);
            const targetPost = tgt ? await getPost(id === tgt.id ? id : tgt.id) : null;

            if ((row.title || "").trim()) {
                entries.push({
                    ref: `post_${id}|post_title`, kind: "post_title", objectId: id, field: "title",
                    source: row.title, target: targetPost?.title || "",
                });
            }
            if ((row.excerpt || "").trim()) {
                entries.push({
                    ref: `post_${id}|post_excerpt`, kind: "post_excerpt", objectId: id, field: "excerpt",
                    source: row.excerpt, target: targetPost?.excerpt || "",
                });
            }
            let blocks: Block[] = [];
            try { blocks = JSON.parse(row.content || "[]"); } catch { blocks = []; }
            const targetBlocks: Block[] = targetPost ? (targetPost.content || []) : [];
            for (const bs of collectBlockStrings(blocks)) {
                const tv = targetBlocks.length ? collectBlockStrings(targetBlocks).find((x) => x.path === bs.path)?.value || "" : "";
                entries.push({
                    ref: `post_${id}|block|${bs.path}`, kind: "post_block", objectId: id, field: bs.path,
                    source: bs.value, target: tv,
                });
            }
            const meta = await getPostMeta(id);
            for (const key of ["seo_title", "seo_description"]) {
                if ((meta[key] || "").trim()) {
                    const tmeta = targetPost ? await getPostMeta(targetPost.id) : {};
                    entries.push({
                        ref: `post_${id}|meta|${key}`, kind: "post_meta", objectId: id, field: key,
                        source: meta[key], target: tmeta[key] || "",
                    });
                }
            }
        }
    }

    if (opts.includeTerms !== false) {
        const terms = (await db.many("SELECT * FROM terms WHERE lang=$1 ORDER BY id ASC", sourceLang)) as any[];
        for (const t of terms) {
            if (idFilter && !idFilter.has(Number(t.id))) continue;
            const id = Number(t.id);
            const siblings = await getTermTranslations(id);
            const tgt = siblings.find((s) => s.lang === targetLang);
            const targetTerm = tgt ? await getTerm(tgt.id) : null;
            if ((t.name || "").trim()) {
                entries.push({
                    ref: `term_${id}|term_name`, kind: "term_name", objectId: id, field: "name",
                    source: t.name, target: targetTerm?.name || "",
                });
            }
            if ((t.description || "").trim()) {
                entries.push({
                    ref: `term_${id}|term_description`, kind: "term_description", objectId: id, field: "description",
                    source: t.description, target: targetTerm?.description || "",
                });
            }
        }
    }

    if (opts.includeStrings) {
        const langs = await getLanguages(false);
        const target = langs.find((l) => l.slug === targetLang);
        if (target) {
            const rows = await getLanguageStrings(target.id);
            for (const r of rows) {
                entries.push({
                    ref: `string|${r.context}|${r.source}`, kind: "string", objectId: target.id,
                    field: r.context || "", source: r.source, target: r.translation || "",
                });
            }
        }
    }

    return entries;
}

// --- Serializers ----------------------------------------------------------

function esc(s: string): string {
    return (s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function xliff12(entries: TranslationEntry[], srcLocale: string, tgtLocale: string): string {
    const body = entries.map((e, i) => {
        const note = e.comment ? `\n      <note>${esc(e.comment)}</note>` : "";
        return `    <trans-unit id="${i + 1}" resname="${esc(e.ref)}">
      <source>${esc(e.source)}</source>
      <target>${esc(e.target)}</target>${note}
    </trans-unit>`;
    }).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="${esc(srcLocale)}" target-language="${esc(tgtLocale)}" datatype="plaintext" original="Rayomand CMS">
    <body>
${body}
    </body>
  </file>
</xliff>`;
}

function xliff21(entries: TranslationEntry[], srcLocale: string, tgtLocale: string): string {
    const units = entries.map((e, i) => {
        const note = e.comment ? `\n      <notes><note>${esc(e.comment)}</note></notes>` : "";
        return `    <unit id="${i + 1}" name="${esc(e.ref)}">
      <segment>
        <source>${esc(e.source)}</source>
        <target>${esc(e.target)}</target>
      </segment>${note}
    </unit>`;
    }).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.1" srcLang="${esc(srcLocale)}" trgLang="${esc(tgtLocale)}">
  <file id="1" original="Rayomand CMS">
${units}
  </file>
</xliff>`;
}

function poEscape(s: string): string {
    return (s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function po(entries: TranslationEntry[], srcLocale: string, tgtLocale: string): string {
    const header = `msgid ""
msgstr ""
"Project-Id-Version: Rayomand CMS\\n"
"Content-Type: text/plain; charset=utf-8\\n"
"Content-Transfer-Encoding: 8bit\\n"
"Language: ${tgtLocale}\\n"
"X-Source-Language: ${srcLocale}\\n"

`;
    const body = entries.map((e) => {
        const ctx = `msgctxt "${poEscape(e.ref)}"`;
        const msgid = `msgid "${poEscape(e.source)}"`;
        const msgstr = `msgstr "${poEscape(e.target)}"`;
        const comment = e.comment ? `#. ${e.comment}\n` : "";
        return `${comment}${ctx}\n${msgid}\n${msgstr}`;
    }).join("\n\n");
    return header + body + "\n";
}

export function serialize(entries: TranslationEntry[], format: ExportFormat, srcLocale: string, tgtLocale: string): { content: string; mime: string; ext: string } {
    switch (format) {
        case "xliff12": return { content: xliff12(entries, srcLocale, tgtLocale), mime: "application/xliff+xml", ext: "xlf" };
        case "xliff21": return { content: xliff21(entries, srcLocale, tgtLocale), mime: "application/xliff+xml", ext: "xlf" };
        case "po": return { content: po(entries, srcLocale, tgtLocale), mime: "text/x-gettext-translation", ext: "po" };
    }
}
