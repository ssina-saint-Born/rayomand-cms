import { getDb, now } from "./db";
import { getPost } from "./posts";
import { getPostMeta } from "./postmeta";
import { authorizeTranslation, createTranslation, savePostTranslationUpdate } from "./translations";
import { canPublish, isAdmin } from "./auth";
import { canAuthorInLanguage } from "./language-access";
import type { User } from "./types";
import { getLanguages, getDefaultLanguage, getLanguageStrings, setLanguageString } from "./languages";
import type { Block } from "./types";

// Machine translation engine with configured providers. A service is a
// provider the owner points the app at. Supported provider kinds:
//
//   * "deepl" — the DeepL v2/translate REST API (key ends in ":fx" for free).
//   * "google" — Google Cloud Translation v2 (Basic) REST API; the API key is
//                supplied directly, no service-account JSON needed.
//   * "llm"   — any OpenAI-compatible chat-completions endpoint (OpenAI,
//               DeepSeek, OpenRouter, Groq, Ollama, vLLM, LM Studio, …). The
//               owner supplies the base URL, API key and model name, so the
//               site can be translated by whichever large language model they
//               prefer, including self-hosted ones.
//
// The engine translates a post's title, excerpt, block content, and SEO meta
// into a target language, creating the translation draft when needed. It also
// translates the site's own UI strings.

export type ServiceKind = "deepl" | "google" | "llm";

export interface TranslationService {
    id: number;
    slug: string;
    name: string;
    kind: ServiceKind;
    base_url: string;
    api_key: string;
    model: string;
    settings: Record<string, any>;
    active: number;
    is_default: number;
    created_at: string;
}

function parseSettings(raw: string): Record<string, any> {
    try {
        const v = JSON.parse(raw || "{}");
        return v && typeof v === "object" ? v : {};
    }
    catch {
        return {};
    }
}

function rowToService(r: any): TranslationService {
    return {
        ...r,
        kind: (r.kind === "deepl" ? "deepl" : r.kind === "google" ? "google" : "llm") as ServiceKind,
        settings: parseSettings(r.settings),
        active: Number(r.active),
        is_default: Number(r.is_default),
    };
}

// The API key is a secret; never hand it to the browser. `publicView` strips it.
export function publicView(s: TranslationService): Omit<TranslationService, "api_key"> & { has_key: boolean } {
    const { api_key, ...rest } = s;
    return { ...rest, has_key: !!api_key };
}

export async function listServices(): Promise<TranslationService[]> {
    const rows = (await getDb().many(
        "SELECT * FROM translation_services ORDER BY is_default DESC, id ASC",
    )) as any[];
    return rows.map(rowToService);
}

export async function getService(id: number): Promise<TranslationService | null> {
    const r = (await getDb().one("SELECT * FROM translation_services WHERE id=$1", id)) as any;
    return r ? rowToService(r) : null;
}

export async function getServiceBySlug(slug: string): Promise<TranslationService | null> {
    const r = (await getDb().one("SELECT * FROM translation_services WHERE slug=$1", slug)) as any;
    return r ? rowToService(r) : null;
}

// The service used when a caller does not name one: the flagged default, then
// the first active provider.
export async function getDefaultService(): Promise<TranslationService | null> {
    const r = (await getDb().one(
        "SELECT * FROM translation_services WHERE active=1 ORDER BY is_default DESC, id ASC LIMIT 1",
    )) as any;
    return r ? rowToService(r) : null;
}

export interface ServiceInput {
    name: string;
    slug?: string;
    kind: ServiceKind;
    base_url?: string;
    api_key?: string;
    model?: string;
    settings?: Record<string, any>;
    active?: boolean | number;
    is_default?: boolean | number;
}

export async function createService(input: ServiceInput): Promise<TranslationService> {
    const db = getDb();
    const slug = (input.slug || input.name || "service")
        .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `service-${Date.now()}`;
    const r = (await db.execute(
        "INSERT INTO translation_services (slug,name,kind,base_url,api_key,model,settings,active,is_default,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
        slug, input.name, input.kind, input.base_url || "", input.api_key || "", input.model || "",
        JSON.stringify(input.settings || {}),
        input.active === undefined || input.active ? 1 : 0,
        input.is_default ? 1 : 0, now(),
    ));
    const id = Number(r.id);
    if (input.is_default) await clearOtherDefaults(id);
    return (await getService(id))!;
}

export async function updateService(id: number, input: Partial<ServiceInput>): Promise<void> {
    const db = getDb();
    const fields: string[] = [];
    const values: any[] = [];
    const push = (col: string, val: any) => { fields.push(`${col}=$${values.length + 1}`); values.push(val); };
    if (input.name !== undefined) push("name", input.name);
    if (input.kind !== undefined) push("kind", input.kind);
    if (input.base_url !== undefined) push("base_url", input.base_url);
    // An empty api_key means "leave the stored secret unchanged".
    if (input.api_key !== undefined && input.api_key !== "") push("api_key", input.api_key);
    if (input.model !== undefined) push("model", input.model);
    if (input.settings !== undefined) push("settings", JSON.stringify(input.settings));
    if (input.active !== undefined) push("active", input.active ? 1 : 0);
    if (input.is_default !== undefined) push("is_default", input.is_default ? 1 : 0);
    if (!fields.length) return;
    values.push(id);
    await db.execute(`UPDATE translation_services SET ${fields.join(",")} WHERE id=$${values.length}`, ...values);
    if (input.is_default) await clearOtherDefaults(id);
}

async function clearOtherDefaults(keepId: number): Promise<void> {
    await getDb().execute("UPDATE translation_services SET is_default=0 WHERE id<>$1", keepId);
}

export async function deleteService(id: number): Promise<void> {
    await getDb().execute("DELETE FROM translation_services WHERE id=$1", id);
    await getDb().execute("DELETE FROM translation_usage WHERE service_id=$1", id);
}

// --- Usage tracking (DeepL-style character accounting) -------------------

export async function recordUsage(serviceId: number, characters: number): Promise<void> {
    await getDb().execute(
        `INSERT INTO translation_usage (service_id,character_count,updated_at) VALUES ($1,$2,$3)
         ON CONFLICT (service_id) DO UPDATE SET character_count=translation_usage.character_count+EXCLUDED.character_count, updated_at=EXCLUDED.updated_at`,
        serviceId, Math.max(0, characters), now(),
    );
}

export async function getUsage(serviceId: number): Promise<{ character_count: number }> {
    const r = (await getDb().one("SELECT character_count FROM translation_usage WHERE service_id=$1", serviceId)) as { character_count: number } | undefined;
    return { character_count: Number(r?.character_count || 0) };
}

// --- Provider adapters ----------------------------------------------------

export interface TranslateRequest {
    texts: string[];
    sourceLang: string;
    targetLang: string;
}

export class MTError extends Error {
    constructor(message: string, readonly status = 400) {
        super(message);
    }
}

// DeepL wants uppercase target codes and specific source codes. Map the
// language rows to DeepL's expected codes; unknown codes fall through upper-cased.
const DEEPL_TARGET: Record<string, string> = {
    en: "EN-US", pt: "PT-PT", zh: "ZH-HANS", he: "HE", no: "NB",
};
const DEEPL_SOURCE: Record<string, string> = {
    en: "EN", pt: "PT", zh: "ZH", no: "NB",
};
function deeplTarget(lang: string): string {
    return DEEPL_TARGET[lang] || lang.toUpperCase();
}
function deeplSource(lang: string): string {
    return DEEPL_SOURCE[lang] || lang.toUpperCase();
}

async function deeplTranslate(service: TranslationService, req: TranslateRequest): Promise<string[]> {
    if (!service.api_key) throw new MTError("DeepL API key is not configured.", 400);
    const free = service.api_key.endsWith(":fx");
    const base = (service.base_url || (free ? "https://api-free.deepl.com" : "https://api.deepl.com")).replace(/\/+$/, "");
    // DeepL accepts up to 50 texts and ~120 KB per request; split accordingly.
    const out: string[] = [];
    for (const batch of splitForDeepL(req.texts)) {
        const body: Record<string, any> = {
            target_lang: deeplTarget(req.targetLang),
            tag_handling: "html",
            split_sentences: "1",
            text: batch,
        };
        if (req.sourceLang) body.source_lang = deeplSource(req.sourceLang);
        if (service.settings?.formality && service.settings.formality !== "default")
            body.formality = service.settings.formality;
        const res = await fetch(`${base}/v2/translate`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `DeepL-Auth-Key ${service.api_key}` },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            const detail = await safeText(res);
            throw new MTError(deeplError(res.status, detail), res.status);
        }
        const json: any = await res.json();
        const arr = Array.isArray(json?.translations) ? json.translations : [];
        if (arr.length !== batch.length)
            throw new MTError("The DeepL response is incomplete.", 502);
        for (const t of arr) out.push(String(t?.text ?? ""));
    }
    return out;
}

function splitForDeepL(texts: string[]): string[][] {
    const chunks: string[][] = [];
    let chunk: string[] = [];
    let size = 0;
    for (const t of texts) {
        const len = t.length;
        if (chunk.length >= 50 || size + len > 120 * 1024) {
            chunks.push(chunk);
            chunk = [];
            size = 0;
        }
        chunk.push(t);
        size += len;
    }
    if (chunk.length) chunks.push(chunk);
    return chunks;
}

function deeplError(status: number, body: string): string {
    switch (status) {
        case 403: return "DeepL authentication failed. Check the API key.";
        case 456: return "The DeepL quota for this billing period is exhausted.";
        case 429: return "Too many requests to DeepL; try again shortly.";
        case 400: return body.includes("glossary") ? "No language pair found in the DeepL glossary." : "DeepL rejected the request.";
        case 404: return "The DeepL server could not be reached.";
        default: return `DeepL returned status ${status}.`;
    }
}

// Google Cloud Translation v2 (Basic). Uses the simple API-key form so the
// owner only needs to paste a key; no service-account JSON is required.
// Handles up to 128 text segments per request, so we batch accordingly.
async function googleTranslate(service: TranslationService, req: TranslateRequest): Promise<string[]> {
    if (!service.api_key) throw new MTError("Google Translate API key is not configured.", 400);
    const base = (service.base_url || "https://translation.googleapis.com").replace(/\/+$/, "");
    const out: string[] = [];
    for (const batch of splitInto(req.texts, 128)) {
        const body: Record<string, any> = {
            q: batch,
            target: req.targetLang,
            format: "html",
        };
        if (req.sourceLang) body.source = req.sourceLang;
        const res = await fetch(`${base}/language/translate/v2?key=${encodeURIComponent(service.api_key)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            const detail = await safeText(res);
            throw new MTError(googleError(res.status, detail), res.status);
        }
        const json: any = await res.json();
        const arr = json?.data?.translations;
        if (!Array.isArray(arr) || arr.length !== batch.length)
            throw new MTError("The Google Translate response is incomplete.", 502);
        for (const t of arr) out.push(String(t?.translatedText ?? ""));
    }
    return out;
}

function googleError(status: number, body: string): string {
    switch (status) {
        case 400: return "Google Translate rejected the request. Check the API key and language codes.";
        case 403: return "Google Translate authentication failed or the API is not enabled for this key.";
        case 429: return "Too many requests to Google Translate; try again shortly.";
        default: return `Google Translate returned status ${status}${body ? `: ${body.slice(0, 160)}` : ""}.`;
    }
}

function splitInto(texts: string[], max: number): string[][] {
    const chunks: string[][] = [];
    for (let i = 0; i < texts.length; i += max) chunks.push(texts.slice(i, i + max));
    return chunks.length ? chunks : [[]];
}

// OpenAI-compatible chat completions. Works with any provider exposing
// /chat/completions under a configurable base URL, including self-hosted models.
async function llmTranslate(service: TranslationService, req: TranslateRequest): Promise<string[]> {
    const base = (service.base_url || "https://api.openai.com/v1").replace(/\/+$/, "");
    if (!service.model) throw new MTError("A model name is required for the language-model provider.", 400);
    const targetName = req.targetLang;
    const sourceName = req.sourceLang || "the source language";
    const payload = JSON.stringify(req.texts);
    const system = [
        "You are a professional translator embedded in a content management system.",
        `Translate every string from ${sourceName} into ${targetName}.`,
        "Return ONLY a JSON array of translated strings, in the exact same order and count as the input array.",
        "Preserve HTML tags, placeholders such as {0} or %s, URLs, code, and numbers exactly.",
        "Do not add commentary, keys, or markdown fences.",
    ].join(" ");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (service.api_key) headers.Authorization = `Bearer ${service.api_key}`;
    const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            model: service.model,
            temperature: Number(service.settings?.temperature ?? 0.2),
            messages: [
                { role: "system", content: system },
                { role: "user", content: `Input array:\n${payload}` },
            ],
        }),
    });
    if (!res.ok) {
        const detail = await safeText(res);
        throw new MTError(`Translation provider error (${res.status}): ${detail.slice(0, 200)}`, res.status);
    }
    const json: any = await res.json();
    const content: string = json?.choices?.[0]?.message?.content ?? "";
    return parseLLMArray(content, req.texts.length);
}

// LLMs occasionally wrap JSON in prose or fences; recover the array leniently.
function parseLLMArray(content: string, expected: number): string[] {
    const trimmed = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
    const tryParse = (s: string): string[] | null => {
        try {
            const v = JSON.parse(s);
            if (Array.isArray(v)) return v.map((x) => String(x ?? ""));
            return null;
        }
        catch {
            return null;
        }
    };
    let arr = tryParse(trimmed);
    if (!arr) {
        const start = trimmed.indexOf("[");
        const end = trimmed.lastIndexOf("]");
        if (start >= 0 && end > start) arr = tryParse(trimmed.slice(start, end + 1));
    }
    if (!arr) throw new MTError("The language model did not return a JSON array of translations.", 502);
    if (arr.length < expected) throw new MTError(`The model returned ${arr.length} translations for ${expected} inputs.`, 502);
    return arr.slice(0, expected);
}

async function safeText(res: Response): Promise<string> {
    try { return await res.text(); } catch { return ""; }
}

export async function providerTranslate(service: TranslationService, req: TranslateRequest): Promise<string[]> {
    if (!req.texts.length) return [];
    if (service.kind === "deepl") return deeplTranslate(service, req);
    if (service.kind === "google") return googleTranslate(service, req);
    return llmTranslate(service, req);
}

// Translate a flat list of strings with the given service, accounting usage.
export async function translateTexts(serviceId: number, texts: string[], sourceLang: string, targetLang: string): Promise<string[]> {
    const service = await getService(serviceId);
    if (!service) throw new MTError("Translation service not found.", 404);
    if (!service.active) throw new MTError("Translation service is inactive.", 400);
    const result = await providerTranslate(service, { texts, sourceLang, targetLang });
    const chars = texts.reduce((n, t) => n + t.length, 0);
    await recordUsage(serviceId, chars);
    return result;
}

// Verify a provider is reachable and credentials work, without translating a
// real post. Used by the "Test connection" button in the settings screen.
export async function testService(service: TranslationService): Promise<{ ok: boolean; detail: string }> {
    try {
        const out = await providerTranslate(service, { texts: ["Hello"], sourceLang: "en", targetLang: "fa" });
        return { ok: true, detail: out[0] ? `Translated sample to: "${out[0]}"` : "Connected." };
    }
    catch (e: any) {
        return { ok: false, detail: e?.message || "Connection failed." };
    }
}

// --- Block content translation -------------------------------------------

// Attribute keys whose string values are prose and should be translated. URLs,
// ids and numeric attributes are deliberately excluded.
const TEXT_KEYS = new Set(["text", "alt", "caption", "citation", "html", "title", "label", "placeholder"]);

interface Slot { get: () => string; set: (v: string) => void; }

// Collect every translatable string inside a block tree as get/set slots, so
// the same structure can be filled back in after translation while preserving
// ids, types and non-text attributes.
function collectSlots(blocks: Block[]): Slot[] {
    const slots: Slot[] = [];
    const walk = (node: any) => {
        if (Array.isArray(node)) {
            node.forEach((item, i) => {
                if (typeof item === "string") {
                    slots.push({ get: () => node[i], set: (v) => { node[i] = v; } });
                }
                else {
                    walk(item);
                }
            });
            return;
        }
        if (node && typeof node === "object") {
            for (const key of Object.keys(node)) {
                const val = node[key];
                if (typeof val === "string" && TEXT_KEYS.has(key) && val.trim()) {
                    slots.push({ get: () => node[key], set: (v) => { node[key] = v; } });
                }
                else if (typeof val === "object" && val !== null) {
                    walk(val);
                }
            }
        }
    };
    walk(blocks);
    return slots;
}

export interface PostTranslationResult {
    post_id: number;
    translated_fields: number;
    characters: number;
}

// Translate a post (title, excerpt, block content, SEO meta) into targetLang.
// Creates the translation draft if it does not exist yet, then fills it.
export async function translatePost(
    sourceId: number,
    targetLang: string,
    serviceId: number,
    user: User,
    opts: { publish?: boolean; overwrite?: boolean } = {},
): Promise<PostTranslationResult> {
    const access = await authorizeTranslation(user, sourceId, targetLang, !!opts.publish);
    if (!access.ok) throw new MTError(access.error, access.status);
    if (access.target?.status === "publish" && !canPublish(user))
        throw new MTError("Forbidden", 403);
    const source = access.source;
    const target = access.target;
    const sourceLang = source.lang || (await getDefaultLanguage())?.slug || "en";
    if (sourceLang === targetLang) throw new MTError("Source and target languages are the same.", 400);

    // Find or create the target-language sibling through the same locked,
    // ACL-aware creation path used by manual translations.
    let targetPostId = target?.id;
    if (!targetPostId) {
        const created = await createTranslation(sourceId, targetLang, user, {
            copyContent: false,
            copyMeta: true,
            copySeo: false,
            publish: false,
        });
        if ("error" in created) throw new MTError(created.error, created.status || 400);
        targetPostId = created.id;
    }

    const targetPost = await getPost(targetPostId);
    if (!targetPost) throw new MTError("Target post could not be loaded.", 500);
    // Respect overwrite: if the sibling already has real content and overwrite
    // is off, only fill fields that are empty.
    const keep = (existing: string) => !opts.overwrite && existing && existing.trim() ? true : false;

    // Build one flat batch: title, excerpt, then block text slots, then meta.
    const meta = await getPostMeta(sourceId);
    const targetMeta = await getPostMeta(targetPostId);
    const metaKeys = ["seo_title", "seo_description"].filter((k) => (meta[k] || "").trim() && (opts.overwrite || !(targetMeta[k] || "").trim()));

    const blockSource = !opts.overwrite && targetPost.content?.length ? targetPost.content : source.content;
    const blocksClone: Block[] = JSON.parse(JSON.stringify(blockSource || []));
    const slots = collectSlots(blocksClone);

    const strings: string[] = [];
    const labels: Array<{ kind: "title" | "excerpt" | "block" | "meta"; index: number; key?: string }> = [];

    if (!keep(targetPost.title)) { strings.push(source.title); labels.push({ kind: "title", index: 0 }); }
    if (!keep(targetPost.excerpt) && (source.excerpt || "").trim()) { strings.push(source.excerpt); labels.push({ kind: "excerpt", index: 0 }); }
    slots.forEach((s, i) => { strings.push(s.get()); labels.push({ kind: "block", index: i }); });
    for (const k of metaKeys) { strings.push(meta[k]); labels.push({ kind: "meta", index: 0, key: k }); }

    if (!strings.length) {
        return { post_id: targetPostId, translated_fields: 0, characters: 0 };
    }

    const translated = await translateTexts(serviceId, strings, sourceLang, targetLang);
    const characters = strings.reduce((n, t) => n + t.length, 0);

    let title = targetPost.title;
    let excerpt = targetPost.excerpt;
    const metaOut: Record<string, string> = {};
    labels.forEach((lbl, i) => {
        const val = translated[i];
        if (lbl.kind === "title") title = val;
        else if (lbl.kind === "excerpt") excerpt = val;
        else if (lbl.kind === "block") slots[lbl.index].set(val);
        else if (lbl.kind === "meta" && lbl.key) metaOut[lbl.key] = val;
    });

    await savePostTranslationUpdate(targetPost, user, {
        title,
        excerpt,
        content: blocksClone,
        status: opts.publish ? "publish" : (targetPost.status === "publish" ? "publish" : "draft"),
    }, { ...targetMeta, ...metaOut });

    return { post_id: targetPostId, translated_fields: strings.length, characters };
}

// Translate all UI strings of a language that are missing or empty, using the
// source text in the default language and machine translation.
export async function translateLanguageStrings(
    languageId: number,
    serviceId: number,
    user: User,
    opts: { overwrite?: boolean } = {},
): Promise<{ translated: number; characters: number }> {
    const langs = await getLanguages(true);
    const target = langs.find((l) => l.id === languageId);
    if (!target) throw new MTError("Language not found.", 404);
    if (!isAdmin(user)) throw new MTError("Forbidden", 403);
    if (!await canAuthorInLanguage(user.id, true, target.slug)) throw new MTError("Forbidden", 403);
    const def = await getDefaultLanguage();
    const sourceLang = def?.slug || "en";
    if (target.slug === sourceLang) throw new MTError("Cannot translate the default language into itself.", 400);

    const rows = await getLanguageStrings(languageId);
    const pending = rows.filter((r) => opts.overwrite || !r.translation.trim());
    if (!pending.length) return { translated: 0, characters: 0 };

    const texts = pending.map((r) => r.source);
    const out = await translateTexts(serviceId, texts, sourceLang, target.slug);
    let translated = 0;
    for (let i = 0; i < pending.length; i++) {
        await setLanguageString(languageId, pending[i].source, out[i], pending[i].context);
        translated++;
    }
    return { translated, characters: texts.reduce((n, t) => n + t.length, 0) };
}
