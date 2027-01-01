"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { Block, Media, Post, Term } from "@/lib/types";
import { BLOCK_DEFS, newBlock, blockLabel } from "@/lib/block-defs";
import { RenderBlocks } from "@/lib/blocks";
import { resolveMediaUrl, mediaReferenceFrom } from "@/lib/media-references";
import type { LayoutDefinition } from "@/lib/modeling/layouts";
import type { DcContentType } from "@/lib/modeling/contentTypes";
import { api } from "@/lib/client";
import MediaPicker from "./MediaPicker";
import StructuredBlockFields from "./StructuredBlockFields";
import { Notice } from "./ui";
import { isStructuredBlockType, validateStructuredBlocks } from "@/lib/structured-blocks";
import DiscoveryPanel, { discoveryValueFrom, emptyDiscoveryValue, type DiscoveryPanelValue } from "@/components/discovery/DiscoveryPanel";
import { discoveryContentFromBlocks } from "@/lib/discovery/content";
type PickerTarget = {
    kind: "block";
    id: string;
    field: string;
} | {
    kind: "gallery";
    id: string;
} | {
    kind: "featured";
} | null;
interface ModerationDetail {
    currentState: string;
    publishedState: boolean;
    workflow: { id: number; states: Array<{ state: string; label: string; published: number }> };
    validTransitions: Array<{ id: number; to_state: string; allowed: boolean }>;
    workingRevision: {
        id: number;
        title: string;
        content: Block[];
        excerpt: string;
        snapshot: Record<string, any>;
    } | null;
}
interface CustomField {
    id: number;
    machine_name: string;
    label: string;
    description: string;
    field_type: string;
    cardinality: number;
    required: number;
    settings: Record<string, unknown>;
}
function isMultiField(field: CustomField): boolean {
    return field.cardinality === -1 || field.cardinality > 1;
}
function customInputValue(field: CustomField, raw: any): any {
    if (raw === null || raw === undefined) return field.field_type === "boolean" ? false : "";
    if (field.field_type === "boolean") return !!raw;
    if (field.field_type === "entity_reference" || field.field_type === "media_reference") {
        return typeof raw === "object" && raw !== null ? (raw.target_id ?? "") : raw;
    }
    return raw;
}
function customFieldInput(field: CustomField, value: any, onChange: (value: any) => void) {
    const v = customInputValue(field, value);
    if (field.field_type === "textarea")
        return <textarea className="rm-input min-h-[60px]" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}/>;
    if (field.field_type === "boolean")
        return <input type="checkbox" checked={!!v} onChange={(e) => onChange(e.target.checked)}/>;
    if (field.field_type === "integer" || field.field_type === "decimal")
        return <input type="number" className="rm-input" step={field.field_type === "decimal" ? "any" : "1"} value={String(v ?? "")} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}/>;
    if (field.field_type === "email")
        return <input type="email" className="rm-input" dir="ltr" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}/>;
    if (field.field_type === "url")
        return <input type="url" className="rm-input" dir="ltr" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}/>;
    if (field.field_type === "datetime")
        return <input type="datetime-local" className="rm-input" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}/>;
    if (field.field_type === "entity_reference" || field.field_type === "media_reference")
        return <input type="number" min={1} step={1} className="rm-input" value={String(v ?? "")} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}/>;
    return <input type="text" className="rm-input" dir="ltr" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}/>;
}
function BlockEdit({ block, onChange, openPicker, }: {
    block: Block;
    onChange: (attrs: Record<string, any>) => void;
    openPicker: (t: PickerTarget) => void;
}) {
    const { t: tr } = useI18n();
    const a = block.attrs;
    const set = (patch: Record<string, any>) => onChange({ ...a, ...patch });
    if (isStructuredBlockType(block.type)) return <StructuredBlockFields block={block} onChange={onChange}/>;
    switch (block.type) {
        case "paragraph":
            return (<textarea className="rm-input min-h-[80px] resize-y" placeholder={tr("Start writing…")} value={a.text || ""} onChange={(e) => set({ text: e.target.value })}/>);
        case "heading":
            return (<div className="flex gap-2 items-center">
          <select className="rm-input w-20" value={a.level || 2} onChange={(e) => set({ level: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 6].map((l) => <option key={l} value={l}>{tr("H")}{l}</option>)}
          </select>
          <input className="rm-input" placeholder={tr("Heading")} value={a.text || ""} onChange={(e) => set({ text: e.target.value })}/>
        </div>);
        case "image":
        case "cover": {
            const imageUrl = resolveMediaUrl(a);
            return (<div className="space-y-2">
          {imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={imageUrl} alt={a.alt || ""} className="max-h-48 rounded border border-rm-border"/>) : null}
          <div className="flex gap-2">
            <button className="rm-btn rm-btn-secondary" onClick={() => openPicker({ kind: "block", id: block.id, field: "url" })}>
              {imageUrl ? tr("Replace image") : tr("Select image")}
            </button>
            {imageUrl && <button className="rm-btn rm-btn-ghost" onClick={() => set({ url: "", media_id: null, visibility: null })}>{tr("Remove")}</button>}
          </div>
          {block.type === "image" ? (<>
              <input className="rm-input" placeholder={tr("Alt text")} value={a.alt || ""} onChange={(e) => set({ alt: e.target.value })}/>
              <input className="rm-input" placeholder={tr("Caption (optional)")} value={a.caption || ""} onChange={(e) => set({ caption: e.target.value })}/>
            </>) : (<input className="rm-input" placeholder={tr("Cover text")} value={a.text || ""} onChange={(e) => set({ text: e.target.value })}/>)}
        </div>);
        }
        case "gallery":
            return (<div className="space-y-2">
          <div className="grid grid-cols-4 gap-2">
            {(a.images || []).map((img: any, i: number) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={i} src={resolveMediaUrl(img)} alt="" className="w-full h-16 object-cover rounded border border-rm-border"/>))}
          </div>
          <button className="rm-btn rm-btn-secondary" onClick={() => openPicker({ kind: "gallery", id: block.id })}>{tr("Add image")}</button>
        </div>);
        case "list": {
            const items: string[] = a.items || [""];
            return (<div className="space-y-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!a.ordered} onChange={(e) => set({ ordered: e.target.checked })}/> {tr("Ordered list")}</label>
          {items.map((it, i) => (<div key={i} className="flex gap-2">
              <input className="rm-input" value={it} onChange={(e) => {
                        const next = [...items];
                        next[i] = e.target.value;
                        set({ items: next });
                    }}/>
              <button className="rm-btn rm-btn-ghost" onClick={() => set({ items: items.filter((_, j) => j !== i) })}>×</button>
            </div>))}
          <button className="rm-btn rm-btn-ghost" onClick={() => set({ items: [...items, ""] })}>{tr("+ Add item")}</button>
        </div>);
        }
        case "quote":
        case "pullquote":
        case "verse":
            return (<div className="space-y-2">
          <textarea className="rm-input min-h-[70px]" placeholder={tr("Text")} value={a.text || ""} onChange={(e) => set({ text: e.target.value })}/>
          {block.type === "quote" && <input className="rm-input" placeholder={tr("Citation")} value={a.citation || ""} onChange={(e) => set({ citation: e.target.value })}/>}
        </div>);
        case "code":
            return <textarea className="rm-input min-h-[100px] font-mono text-sm" placeholder={tr("Code")} value={a.text || ""} onChange={(e) => set({ text: e.target.value })}/>;
        case "html":
            return <textarea className="rm-input min-h-[100px] font-mono text-sm" placeholder={tr("<p>Custom HTML</p>")} value={a.html || ""} onChange={(e) => set({ html: e.target.value })}/>;
        case "separator":
            return <hr className="border-t-2 border-rm-border w-24 mx-auto"/>;
        case "spacer":
            return (<label className="flex items-center gap-2 text-sm">{tr("Height (px)")}<input type="number" className="rm-input w-28" value={a.height || 40} onChange={(e) => set({ height: Number(e.target.value) })}/>
        </label>);
        case "buttons": {
            const buttons = a.buttons || [{ text: "Button", url: "" }];
            return (<div className="space-y-2">
          {buttons.map((b: any, i: number) => (<div key={i} className="flex gap-2">
              <input className="rm-input" placeholder={tr("Label")} value={b.text} onChange={(e) => {
                        const next = [...buttons];
                        next[i] = { ...b, text: e.target.value };
                        set({ buttons: next });
                    }}/>
              <input className="rm-input" placeholder="https://" value={b.url} onChange={(e) => {
                        const next = [...buttons];
                        next[i] = { ...b, url: e.target.value };
                        set({ buttons: next });
                    }}/>
              <button className="rm-btn rm-btn-ghost" onClick={() => set({ buttons: buttons.filter((_: any, j: number) => j !== i) })}>×</button>
            </div>))}
          <button className="rm-btn rm-btn-ghost" onClick={() => set({ buttons: [...buttons, { text: "Button", url: "" }] })}>{tr("+ Add button")}</button>
        </div>);
        }
        case "embed":
            return <input className="rm-input" placeholder="https://…" value={a.url || ""} onChange={(e) => set({ url: e.target.value })}/>;
        case "layout":
            return <div className="text-sm space-y-1">
              <div className="font-semibold text-rm-dark">{tr("Reusable layout")}</div>
              <div className="text-rm-muted break-all" dir="ltr">{a.machine_name || a.layout_id || tr("Missing layout")}</div>
              <p className="text-xs text-rm-muted">{tr("Changes to this layout appear wherever it is used.")}</p>
            </div>;
        case "section":
            return <div className="text-sm space-y-1">
              <div className="font-semibold text-rm-dark">{tr("Reusable section")}</div>
              <div className="text-rm-muted break-all" dir="ltr">{a.machine_name || a.layout_id} / {a.section_machine_name || a.section_id}</div>
              <p className="text-xs text-rm-muted">{tr("Changes to this layout appear wherever it is used.")}</p>
            </div>;
        default:
            return <p className="text-sm text-rm-muted">{tr("Unsupported block.")}</p>;
    }
}
export default function PostEditor({ postId, type }: {
    postId?: number;
    type: "post" | "page";
}) {
    const { t: tr } = useI18n();
    const router = useRouter();
    const [loading, setLoading] = useState(true);
    const [title, setTitle] = useState("");
    const [slug, setSlug] = useState("");
    const [blocks, setBlocks] = useState<Block[]>([newBlock("paragraph")]);
    const [layouts, setLayouts] = useState<LayoutDefinition[]>([]);
    const [excerpt, setExcerpt] = useState("");
    const [status, setStatus] = useState("draft");
    const [contentTypes, setContentTypes] = useState<DcContentType[]>([]);
    const [contentTypeId, setContentTypeId] = useState<number | null>(null);
    const [customFields, setCustomFields] = useState<CustomField[]>([]);
    const [customValues, setCustomValues] = useState<Record<string, any>>({});
    const [customFieldsLoaded, setCustomFieldsLoaded] = useState(false);
    const [moderation, setModeration] = useState<ModerationDetail | null>(null);
    const [categoryIds, setCategoryIds] = useState<number[]>([]);
    const [tagIds, setTagIds] = useState<number[]>([]);
    const [featured, setFeatured] = useState<Media | null>(null);
    const [featuredMediaId, setFeaturedMediaId] = useState<number | null>(null);
    const [commentStatus, setCommentStatus] = useState<"open" | "closed">("open");
    const [sticky, setSticky] = useState(false);
    const [format, setFormat] = useState("standard");
    const [categories, setCategories] = useState<Term[]>([]);
    const [tags, setTags] = useState<Term[]>([]);
    const [saving, setSaving] = useState(false);
    // Multilingual: current content language + its translation siblings.
    const [lang, setLang] = useState("");
    const [languages, setLanguages] = useState<{ id: number; name: string; slug: string }[]>([]);
    const [translations, setTranslations] = useState<{ id: number; lang: string; title: string; slug: string; status: string }[]>([]);
    const [defaultLang, setDefaultLang] = useState("");
    const [aiBusy, setAiBusy] = useState("");
    const [discovery, setDiscovery] = useState<DiscoveryPanelValue>(emptyDiscoveryValue);
    const [protectionPassword, setProtectionPassword] = useState("");
    const [clearProtection, setClearProtection] = useState(false);
    const [passwordProtected, setPasswordProtected] = useState(false);
    // Scheduling (status === "future")
    const [scheduledAt, setScheduledAt] = useState("");
    const [message, setMessage] = useState<{
        type: "success" | "error";
        text: string;
    } | null>(null);
    const [inserterOpen, setInserterOpen] = useState(false);
    const [preview, setPreview] = useState(false);
    const [picker, setPicker] = useState<PickerTarget>(null);
    const [newCat, setNewCat] = useState("");
    const [newTag, setNewTag] = useState("");
    const [savedId, setSavedId] = useState<number | undefined>(postId);
    const loadTerms = useCallback(async () => {
        const [c, t] = await Promise.all([
            api<Term[]>("/api/content/categories"),
            api<Term[]>("/api/content/tags"),
        ]);
        setCategories(c);
        setTags(t);
    }, []);
    useEffect(() => {
        (async () => {
            await loadTerms();
            api<LayoutDefinition[]>("/api/modeling/layouts").then(setLayouts).catch(() => setLayouts([]));
            api<DcContentType[]>("/api/modeling/content-types").then(setContentTypes).catch(() => setContentTypes([]));
            // Load available languages once; default to the site's default.
            try {
                const [langs, settings] = await Promise.all([
                    api<{ id: number; name: string; slug: string }[]>("/api/content/languages"),
                    api<Record<string, any>>("/api/content/settings").catch(() => ({} as Record<string, any>)),
                ]);
                setLanguages(langs);
                const def = (settings as any).default_language || langs[0]?.slug || "";
                setDefaultLang(def);
                setLang((cur) => cur || def);
            }
            catch { /* languages not configured yet */ }
            if (postId) {
                try {
                    const p = await api<Post>(`/api/content/${type === "page" ? "pages" : "posts"}/${postId}`);
                    const detail = p.content_type_id
                        ? await api<ModerationDetail>(`/api/modeling/moderation/posts/${postId}`).catch(() => null)
                        : null;
                    const working = detail?.workingRevision;
                    const snapshot = working?.snapshot || {};
                    setModeration(detail);
                    setTitle(working ? working.title : p.title);
                    setSlug(snapshot.slug !== undefined ? String(snapshot.slug || "") : p.slug);
                    const workingContent = working ? working.content : p.content;
                    setBlocks(workingContent.length ? workingContent : [newBlock("paragraph")]);
                    setExcerpt(working ? working.excerpt : p.excerpt);
                    setStatus(p.status);
                    setPasswordProtected(Boolean((p as any).password_protected));
                    setProtectionPassword("");
                    setClearProtection(false);
                    setContentTypeId(p.content_type_id || null);
                    setCategoryIds(Array.isArray(snapshot.category_ids)
                        ? snapshot.category_ids.map(Number)
                        : (p.categories || []).map((c) => c.id));
                    setTagIds(Array.isArray(snapshot.tag_ids)
                        ? snapshot.tag_ids.map(Number)
                        : (p.tags || []).map((t) => t.id));
                    const liveFeaturedId = p.featured_media_id ?? p.featured_media?.id ?? null;
                    const nextFeaturedId = snapshot.featured_media_id !== undefined
                        ? (snapshot.featured_media_id == null ? null : Number(snapshot.featured_media_id))
                        : liveFeaturedId;
                    setFeaturedMediaId(nextFeaturedId);
                    let nextFeatured = p.featured_media || null;
                    if (nextFeaturedId !== liveFeaturedId) {
                        nextFeatured = nextFeaturedId
                            ? await api<Media>(`/api/content/media/${nextFeaturedId}`).catch(() => null)
                            : null;
                    }
                    setFeatured(nextFeatured);
                    setCommentStatus(snapshot.comment_status === "closed" ? "closed" : snapshot.comment_status === "open" ? "open" : p.comment_status);
                    setSticky(!!Number(snapshot.sticky ?? p.sticky));
                    setFormat(snapshot.format !== undefined ? String(snapshot.format || "") : p.format);
                    const workingScheduledAt = snapshot.scheduled_at !== undefined
                        ? snapshot.scheduled_at
                        : (p.status === "future" ? p.published_at : null);
                    if (workingScheduledAt) {
                        // datetime-local wants local wall-clock, not ISO-Z.
                        const d = new Date(String(workingScheduledAt));
                        const pad = (n: number) => String(n).padStart(2, "0");
                        setScheduledAt(Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
                    }
                    else {
                        setScheduledAt("");
                    }
                    const s = { ...(p.seo || {}), ...(snapshot.seo && typeof snapshot.seo === "object" ? snapshot.seo : {}) };
                    const discoverySource = snapshot.discovery && typeof snapshot.discovery === "object"
                        ? snapshot.discovery
                        : (p as any).discovery;
                    setDiscovery(discoveryValueFrom({
                        profile: discoverySource?.profile || {
                            seo_title: String(s.seo_title || ""),
                            meta_description: String(s.seo_description || ""),
                            canonical_url: String(s.seo_canonical || ""),
                            social_image: String(s.seo_image || ""),
                            robots_index: String(s.seo_noindex || "") === "1" ? "noindex" : "inherit",
                        },
                        keyphrases: discoverySource?.keyphrases,
                    }));
                    if (snapshot.lang !== undefined) setLang(String(snapshot.lang || ""));
                    else if (p.lang) setLang(p.lang);
                    try {
                        const sibs = await api<{ id: number; lang: string; title: string; slug: string; status: string }[]>(`/api/content/translations?post_id=${postId}`);
                        setTranslations(sibs);
                    }
                    catch { /* no siblings */ }
                }
                catch (e: any) {
                    setMessage({ type: "error", text: e.message });
                }
            }
            setLoading(false);
        })();
    }, [postId, type, loadTerms]);
    useEffect(() => {
        let cancelled = false;
        if (!contentTypeId) {
            setCustomFields([]);
            setCustomValues({});
            setCustomFieldsLoaded(false);
            return;
        }
        setCustomFieldsLoaded(false);
        (async () => {
            try {
                const defs = await api<{ items: CustomField[] }>(`/api/modeling/content-types/${contentTypeId}/fields`);
                if (cancelled)
                    return;
                const fields = defs.items || [];
                let values: Record<string, any> = {};
                if (savedId) {
                    try {
                        const stored = await api<Record<string, any>>(`/api/modeling/entity-fields?table=posts&id=${savedId}&content_type_id=${contentTypeId}`);
                        if (cancelled)
                            return;
                        values = stored || {};
                    }
                    catch {
                        if (cancelled)
                            return;
                        values = {};
                    }
                }
                const normalized: Record<string, any> = {};
                for (const field of fields) {
                    const existing = values[field.machine_name];
                    if (isMultiField(field)) {
                        if (Array.isArray(existing))
                            normalized[field.machine_name] = existing;
                        else if (existing === undefined || existing === null || existing === "")
                            normalized[field.machine_name] = [];
                        else
                            normalized[field.machine_name] = [existing];
                    }
                    else {
                        normalized[field.machine_name] = existing === undefined ? "" : existing;
                    }
                }
                setCustomFields(fields);
                setCustomValues(normalized);
                setCustomFieldsLoaded(true);
            }
            catch (e: any) {
                if (cancelled)
                    return;
                setCustomFields([]);
                setCustomValues({});
                setCustomFieldsLoaded(false);
                setMessage({ type: "error", text: e.message || tr("Could not load custom fields.") });
            }
        })();
        return () => { cancelled = true; };
    }, [contentTypeId, savedId, tr]);
    function updateCustomValue(machine: string, value: any) {
        setCustomValues((prev) => ({ ...prev, [machine]: value }));
    }
    function buildCustomPayload(): Record<string, any> {
        const payload: Record<string, any> = {};
        for (const field of customFields) {
            const value = customValues[field.machine_name];
            if (isMultiField(field)) {
                const items = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
                const cleaned = items.filter((item) => item !== "" && item !== null && item !== undefined);
                payload[field.machine_name] = cleaned;
            }
            else {
                if (value === undefined || value === null || value === "" || value === false) {
                    if (field.required || value === false) payload[field.machine_name] = value === undefined ? "" : value;
                    continue;
                }
                payload[field.machine_name] = value;
            }
        }
        return payload;
    }
    function updateBlock(id: string, attrs: Record<string, any>) {
        setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, attrs } : b)));
    }
    function addBlock(t: string) {
        setBlocks((prev) => [...prev, newBlock(t)]);
        setInserterOpen(false);
    }
    function insertLayout(layout: LayoutDefinition, region?: LayoutDefinition["regions"][number]) {
        const block = newBlock(region ? "section" : "layout");
        block.attrs = region ? {
            layout_id: layout.id,
            machine_name: layout.machine_name,
            section_id: region.id,
            section_machine_name: region.machine_name,
        } : { layout_id: layout.id, machine_name: layout.machine_name };
        setBlocks((prev) => [...prev, block]);
        setInserterOpen(false);
    }
    function moveBlock(id: string, dir: -1 | 1) {
        setBlocks((prev) => {
            const i = prev.findIndex((b) => b.id === id);
            const j = i + dir;
            if (i < 0 || j < 0 || j >= prev.length)
                return prev;
            const next = [...prev];
            [next[i], next[j]] = [next[j], next[i]];
            return next;
        });
    }
    function removeBlock(id: string) {
        setBlocks((prev) => prev.filter((b) => b.id !== id));
    }
    function onPick(m: Media) {
        if (!picker)
            return;
        if (picker.kind === "featured") {
            setFeatured(m);
            setFeaturedMediaId(m.id);
        }
        else if (picker.kind === "gallery") {
            const b = blocks.find((x) => x.id === picker.id);
            if (b)
                updateBlock(picker.id, { ...b.attrs, images: [...(b.attrs.images || []), mediaReferenceFrom(m)] });
        }
        else {
            const b = blocks.find((x) => x.id === picker.id);
            if (b)
                updateBlock(picker.id, { ...b.attrs, ...mediaReferenceFrom(m), [picker.field]: m.url });
        }
        setPicker(null);
    }
    async function addTerm(tax: "category" | "tag") {
        const name = tax === "category" ? newCat : newTag;
        if (!name.trim())
            return;
        try {
            const term = await api<Term>(`/api/content/${tax === "category" ? "categories" : "tags"}`, {
                method: "POST",
                body: JSON.stringify({ name }),
            });
            await loadTerms();
            if (tax === "category") {
                setCategoryIds((p) => p.includes(term.id) ? p : [...p, term.id]);
                setNewCat("");
            }
            else {
                setTagIds((p) => p.includes(term.id) ? p : [...p, term.id]);
                setNewTag("");
            }
        }
        catch (e: any) {
            setMessage({ type: "error", text: e.message });
        }
    }
    async function save(newStatus?: string) {
        const blockErrors = validateStructuredBlocks(blocks);
        if (blockErrors.length) {
            setMessage({ type: "error", text: blockErrors[0] });
            return;
        }
        setSaving(true);
        setMessage(null);
        const payload = {
            title, slug, content: blocks, excerpt,
            status: newStatus || status,
            content_type_id: contentTypeId,
            category_ids: categoryIds, tag_ids: tagIds,
            featured_media_id: featuredMediaId,
            parent_id: moderation?.workingRevision?.snapshot.parent_id,
            menu_order: moderation?.workingRevision?.snapshot.menu_order,
            comment_status: commentStatus, sticky: sticky ? 1 : 0, format,
            scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
            lang: lang || undefined,
            discovery,
            protection_password: clearProtection || protectionPassword ? (clearProtection ? "" : protectionPassword) : undefined,
        };
        try {
            const base = `/api/content/${type === "page" ? "pages" : "posts"}`;
            let result: Post;
            if (savedId)
                result = await api<Post>(`${base}/${savedId}`, { method: "PATCH", body: JSON.stringify(payload) });
            else
                result = await api<Post>(base, { method: "POST", body: JSON.stringify(payload) });
            setSavedId(result.id);
            setContentTypeId(result.content_type_id || contentTypeId);
            const savedPostId = result.id || savedId;
            const savedCtId = result.content_type_id || contentTypeId;
            if (savedPostId && savedCtId && customFieldsLoaded && customFields.length > 0) {
                await api(`/api/modeling/entity-fields?table=posts&id=${savedPostId}&content_type_id=${savedCtId}`, {
                    method: "PUT",
                    body: JSON.stringify(buildCustomPayload()),
                });
            }
            const moderated = (result as Post).moderation;
            let submitted = false;
            if (moderated) {
                setStatus(result.status);
                const detail = await api<ModerationDetail>(`/api/modeling/moderation/posts/${result.id}`);
                setModeration(detail);
                if (newStatus === "publish") {
                    if (!detail.workingRevision)
                        throw new Error(tr("The working revision is no longer available. Refresh and try again."));
                    const publishTransition = (detail.validTransitions || []).find((item: any) => item.allowed
                        && detail.workflow.states.some((state: any) => state.state === item.to_state && state.published));
                    const transition = publishTransition || (detail.validTransitions || []).find((item: any) => item.allowed);
                    if (!transition)
                        throw new Error(tr("No allowed workflow transition is available."));
                    await api(`/api/modeling/moderation/posts/${result.id}/transition`, {
                        method: "POST",
                        body: JSON.stringify({ transition_id: transition.id, revision_id: detail.workingRevision.id }),
                    });
                    submitted = !publishTransition;
                    if (publishTransition) setStatus("publish");
                    setModeration(await api<ModerationDetail>(`/api/modeling/moderation/posts/${result.id}`));
                    router.refresh();
                }
            }
            else {
                setStatus(result.status);
                setModeration(null);
            }
            if (!moderated) setSlug(result.slug);
            setPasswordProtected(Boolean((result as any).password_protected));
            setProtectionPassword("");
            setClearProtection(false);
            setMessage({ type: "success", text: moderated
                ? submitted ? tr("Working revision submitted for review.") : tr("Working revision saved.")
                : tr("{0} saved ({1}).", { "0": tr(type === "page" ? "Page" : "Post"), "1": tr(result.status) }) });
            if (!postId)
                router.replace(`/studio/editor/${result.id}`);
        }
        catch (e: any) {
            setMessage({ type: "error", text: e.message });
        }
        setSaving(false);
    }
    if (loading)
        return <p className="text-rm-muted text-sm">{tr("Loading editor…")}</p>;

    // Create a translation of the currently saved post in the chosen language,
    // then jump to it so the author can adjust the copy.
    async function addTranslation(targetLang: string) {
        if (!savedId)
            return;
        setMessage(null);
        try {
            const res = await api<{ id: number }>("/api/content/translations", {
                method: "POST",
                body: JSON.stringify({ action: "create", source_id: savedId, lang: targetLang, copy_content: true, copy_meta: true }),
            });
            router.push(`/studio/editor/${res.id}`);
        }
        catch (e: any) {
            setMessage({ type: "error", text: e.message });
        }
    }
    async function syncTranslation() {
        if (!savedId)
            return;
        try {
            await api("/api/content/translations", { method: "POST", body: JSON.stringify({ action: "sync", source_id: savedId }) });
            setMessage({ type: "success", text: tr("Metadata synchronized to translations.") });
        }
        catch (e: any) {
            setMessage({ type: "error", text: e.message });
        }
    }
    // Machine-translate the current post into a language and jump to the draft.
    async function aiTranslate(targetLang: string) {
        if (!savedId)
            return;
        setMessage(null);
        setAiBusy(targetLang);
        try {
            const res = await api<{ post_id: number; translated_fields: number }>("/api/content/machine-translate", {
                method: "POST",
                body: JSON.stringify({ action: "post", source_id: savedId, lang: targetLang, overwrite: true }),
            });
            router.push(`/studio/editor/${res.post_id}`);
        }
        catch (e: any) {
            setMessage({ type: "error", text: e.message });
        }
        finally {
            setAiBusy("");
        }
    }
    const missingLangs = languages.filter((l) => !translations.some((t) => t.lang === l.slug));
    const availableContentTypes = contentTypes.filter((ct) => ct.entity_type === type || (ct.entity_type === "custom" && ct.base_type === type));
    const selectedContentType = availableContentTypes.find((ct) => ct.id === contentTypeId);
    const isModerated = !!moderation || !!selectedContentType?.workflow_id;
    const canPublishTransition = !!moderation?.validTransitions.some((transition) => transition.allowed
        && moderation.workflow.states.some((state) => state.state === transition.to_state && state.published));
    const moderationLabel = moderation?.workflow.states.find((state) => state.state === moderation.currentState)?.label || moderation?.currentState;
    const toggle = (arr: number[], id: number) => arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];
    return (<div>
      <div className="ry-editor-toolbar">
        <h1 className="text-[23px] text-rm-dark">{postId ? tr("Edit {0}", {"0": tr(type === "page" ? "Page" : "Post")}) : tr("Add New {0}", {"0": tr(type === "page" ? "Page" : "Post")})}</h1>
        <div className="flex items-center gap-2">
          {savedId && status === "publish" && (<a className="rm-btn rm-btn-ghost" href={`/read/${slug}`} target="_blank" rel="noreferrer">{tr("View")}</a>)}
          <button className="rm-btn rm-btn-secondary" onClick={() => setPreview((p) => !p)}>{preview ? tr("Edit") : tr("Preview")}</button>
          <button className="rm-btn rm-btn-secondary" disabled={saving} onClick={() => save("draft")}>{isModerated ? tr("Save working revision") : tr("Save Draft")}</button>
          {!isModerated && status === "future" ? (
            <button className="rm-btn rm-btn-primary" disabled={saving || !scheduledAt} onClick={() => save("future")}>{saving ? tr("Saving…") : tr("Schedule")}</button>
          ) : (
            <button className="rm-btn rm-btn-primary" disabled={saving} onClick={() => save("publish")}>{saving ? tr("Saving…") : isModerated ? (status === "publish" ? tr("Update") : canPublishTransition ? tr("Publish") : tr("Submit for review")) : status === "publish" ? tr("Update") : tr("Publish")}</button>
          )}
        </div>
      </div>

      {message && <Notice type={message.type}>{tr(message.text)}</Notice>}

      <div className="ry-editor-layout">
        <div className="rm-admin-card ry-editor-canvas">
          {preview ? (<div>
              <h1 className="text-3xl font-bold mb-4">{title || tr("(no title)")}</h1>
              <RenderBlocks blocks={blocks} layouts={layouts} title={title}/>
            </div>) : (<div>
              <input className="ry-editor-title" placeholder={tr("Add title")} value={title} onChange={(e) => setTitle(e.target.value)}/>
              <div className="space-y-3">
                {blocks.map((b, i) => (<div key={b.id} className="ry-editor-block group">
                    <div className="ry-editor-block-bar">
                      <span className="text-xs font-semibold text-rm-muted">{tr(blockLabel(b.type))}</span>
                      <div className="flex items-center gap-1 opacity-60 group-hover:opacity-100">
                        <button className="px-1.5 hover:text-rm-blue" title={tr("Move up")} onClick={() => moveBlock(b.id, -1)} disabled={i === 0}>↑</button>
                        <button className="px-1.5 hover:text-rm-blue" title={tr("Move down")} onClick={() => moveBlock(b.id, 1)} disabled={i === blocks.length - 1}>↓</button>
                        <button className="px-1.5 hover:text-rm-red" title={tr("Remove")} onClick={() => removeBlock(b.id)}>×</button>
                      </div>
                    </div>
                    <div className="p-3">
                      <BlockEdit block={b} onChange={(attrs) => updateBlock(b.id, attrs)} openPicker={setPicker}/>
                    </div>
                  </div>))}
              </div>

              <div className="mt-4 relative">
                <button className="rm-btn rm-btn-secondary" onClick={() => setInserterOpen((o) => !o)}>{tr("+ Add block")}</button>
                {inserterOpen && (<div className="ry-popover absolute z-10 mt-2 w-80 max-w-[calc(100vw-80px)] rm-admin-card p-3 space-y-3">
                    <div className="grid grid-cols-3 gap-2">
                      {BLOCK_DEFS.filter((d) => d.type !== "layout" && d.type !== "section").map((d) => (<button key={d.type} onClick={() => addBlock(d.type)} className="flex flex-col items-center gap-1 p-2 rounded hover:bg-rm-gray text-xs">
                        <span className="text-lg text-rm-blue">{d.icon}</span>
                        {tr(d.label)}
                      </button>))}
                    </div>
                    <div className="border-t border-rm-border pt-2">
                      <div className="text-xs font-semibold text-rm-dark mb-1">{tr("Reusable layouts")}</div>
                      {layouts.length === 0 ? <p className="text-xs text-rm-muted">{tr("No layouts yet.")} <a href="/studio/layouts" className="text-rm-blue hover:underline">{tr("Create a layout")}</a></p> : (
                        <div className="space-y-2 max-h-56 overflow-y-auto">
                          {layouts.map((layout) => (<div key={layout.id} className="border border-rm-border rounded p-2 space-y-1">
                            <button className="text-start w-full text-xs font-semibold text-rm-blue hover:underline" onClick={() => insertLayout(layout)}>{tr("Insert layout")}: {layout.label}</button>
                            <div className="flex flex-wrap gap-1">
                              {layout.regions.map((region) => (<button key={region.id} className="ry-badge text-[11px]" onClick={() => insertLayout(layout, region)} title={tr("Insert section")}>{region.label}</button>))}
                            </div>
                          </div>))}
                        </div>
                      )}
                    </div>
                  </div>)}
              </div>
            </div>)}
        </div>

        <div className="ry-editor-inspector space-y-4">
          <div className="rm-admin-card p-4 space-y-3">
            <h3 className="font-semibold text-sm text-rm-dark">{tr("Status &amp; visibility")}</h3>
            <label className="block text-xs text-rm-muted">{tr("Content type")}<select className="rm-input mt-1" value={contentTypeId || ""} disabled={!!savedId} onChange={(e) => { setContentTypeId(e.target.value ? Number(e.target.value) : null); setModeration(null); }}>
                <option value="">{tr("Standard {0}", {"0": tr(type === "page" ? "Page" : "Post")})}</option>
                {availableContentTypes.map((ct) => <option key={ct.id} value={ct.id}>{ct.label}</option>)}
              </select>
            </label>
            <label className="block text-xs text-rm-muted">{tr("Status")}<select className="rm-input mt-1" value={status} disabled={isModerated} onChange={(e) => setStatus(e.target.value)}>
                <option value="draft">{tr("Draft")}</option>
                <option value="pending">{tr("Pending Review")}</option>
                <option value="publish">{tr("Published")}</option>
                <option value="future">{tr("Scheduled")}</option>
                <option value="private">{tr("Private")}</option>
              </select>
            </label>
            {isModerated && (<div className="rounded border border-rm-border bg-rm-gray px-3 py-2 text-xs">
              <span className="text-rm-muted">{tr("Moderation state")}: </span>
              <span className="font-semibold text-rm-dark">{moderationLabel || tr("Draft")}</span>
              {moderation && <a className="ms-2 text-rm-blue hover:underline" href="/studio/moderation">{tr("Open moderation")}</a>}
            </div>)}
            {!isModerated && status === "future" && (<label className="block text-xs text-rm-muted">{tr("Publish at")}<input type="datetime-local" className="rm-input mt-1" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)}/></label>)}
            {type === "post" && (<label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={sticky} onChange={(e) => setSticky(e.target.checked)}/> {tr("Stick to top")}</label>)}
            <label className="block text-xs text-rm-muted">{tr("Slug")}<input className="rm-input mt-1" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder={tr("auto-generated")}/>
            </label>
            {languages.length > 1 && (<label className="block text-xs text-rm-muted">{tr("Language")}
                <select className="rm-input mt-1" value={lang} onChange={(e) => setLang(e.target.value)}>
                  {languages.map((l) => <option key={l.slug} value={l.slug}>{l.name}</option>)}
                </select>
              </label>)}
          </div>

          {contentTypeId && customFields.length > 0 && (<div className="rm-admin-card p-4 space-y-3">
              <h3 className="font-semibold text-sm text-rm-dark">{tr("Custom fields")}</h3>
              {!customFieldsLoaded && <p className="text-xs text-rm-muted">{tr("Loading custom fields…")}</p>}
              {customFields.map((field) => {
                  const multi = isMultiField(field);
                  const value = customValues[field.machine_name];
                  const max = field.cardinality > 1 ? field.cardinality : null;
                  if (multi) {
                      const items: any[] = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [""] : [value];
                      return (<div key={field.id} className="space-y-1">
                          <div className="text-xs text-rm-muted">{tr(field.label)}{field.required ? " *" : ""}</div>
                          {field.description && <p className="text-xs text-rm-muted">{field.description}</p>}
                          {items.map((item, index) => (<div key={index} className="flex gap-2 items-center">
                              <div className="flex-1">{customFieldInput(field, item, (next) => {
                                  const copy = [...items];
                                  copy[index] = next;
                                  updateCustomValue(field.machine_name, copy);
                              })}</div>
                              <button type="button" className="rm-btn rm-btn-ghost" title={tr("Remove")} onClick={() => updateCustomValue(field.machine_name, items.filter((_, i) => i !== index))}>×</button>
                            </div>))}
                          {(!max || items.length < max) && <button type="button" className="rm-btn rm-btn-ghost text-xs" onClick={() => updateCustomValue(field.machine_name, [...items, ""])}>{tr("+ Add value")}</button>}
                        </div>);
                  }
                  return (<div key={field.id} className="space-y-1">
                      <div className="text-xs text-rm-muted">{tr(field.label)}{field.required ? " *" : ""}</div>
                      {field.description && <p className="text-xs text-rm-muted">{field.description}</p>}
                      <div>{customFieldInput(field, value, (next) => updateCustomValue(field.machine_name, next))}</div>
                    </div>);
              })}
            </div>)}

          {languages.length > 1 && (<div className="rm-admin-card p-4 space-y-2">
              <h3 className="font-semibold text-sm text-rm-dark">{tr("Translations")}</h3>
              {translations.length === 0 && <p className="text-xs text-rm-muted">{tr("This is the original. Add a translation below.")}</p>}
              <ul className="space-y-1">
                {translations.map((t) => {
                    const name = languages.find((l) => l.slug === t.lang)?.name || t.lang;
                    const current = savedId === t.id;
                    return (<li key={t.id} className="flex items-center gap-2 text-sm">
                        <span className="ry-badge">{name}</span>
                        {current ? <span className="text-rm-muted text-xs">{tr("(current)")}</span>
                            : <button className="text-rm-blue hover:underline text-xs" onClick={() => router.push(`/studio/editor/${t.id}`)}>{tr("Edit")}</button>}
                        <span className="text-xs text-rm-muted truncate">{tr(t.status)}</span>
                      </li>);
                })}
              </ul>
              {savedId && missingLangs.length > 0 && (<div className="flex flex-wrap gap-2 pt-1">
                  {missingLangs.map((l) => (<button key={l.slug} className="rm-btn rm-btn-secondary text-xs" onClick={() => addTranslation(l.slug)}>+ {l.name}</button>))}
                </div>)}
              {savedId && missingLangs.length > 0 && (<div className="flex flex-wrap gap-2 pt-1 border-t border-rm-border mt-1">
                  <span className="text-xs text-rm-muted self-center">{tr("Translate with AI:")}</span>
                  {missingLangs.map((l) => (<button key={l.slug} className="rm-btn rm-btn-ghost text-xs" disabled={!!aiBusy} onClick={() => aiTranslate(l.slug)}>{aiBusy === l.slug ? tr("Translating…") : l.name}</button>))}
                </div>)}
              {savedId && translations.length > 1 && (<button className="rm-btn rm-btn-ghost text-xs" onClick={syncTranslation}>{tr("Sync metadata to translations")}</button>)}
              {!savedId && <p className="text-xs text-rm-muted">{tr("Save the post before adding translations.")}</p>}
            </div>)}

          <div className="rm-admin-card p-4 space-y-2">
            <h3 className="font-semibold text-sm text-rm-dark">{tr("Excerpt")}</h3>
            <textarea className="rm-input min-h-[70px]" value={excerpt} onChange={(e) => setExcerpt(e.target.value)}/>
          </div>

          <div className="rm-admin-card p-4 space-y-2">
            <h3 className="font-semibold text-sm text-rm-dark">{tr("Content access")}</h3>
            {passwordProtected && <p className="text-xs text-rm-muted">{tr("Password protection is active. Leave the field blank to keep it, or clear it to remove protection.")}</p>}
            <label className="block text-xs text-rm-muted">{tr("Content password")}
              <input className="rm-input mt-1" type="password" autoComplete="new-password" maxLength={256} value={protectionPassword} disabled={clearProtection} onChange={(event) => setProtectionPassword(event.target.value)} placeholder={passwordProtected ? tr("New password") : tr("Optional")} />
            </label>
            {passwordProtected && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={clearProtection} onChange={(event) => { setClearProtection(event.target.checked); if (event.target.checked) setProtectionPassword(""); }} /> {tr("Remove password protection")}
            </label>}
          </div>

          <DiscoveryPanel
            kind={type}
            id={savedId}
            value={discovery}
            onChange={setDiscovery}
            title={title}
            content={discoveryContentFromBlocks(blocks)}
            description={excerpt}
            slug={slug}
            locale={lang || defaultLang || "en"}
          />

          {type === "post" && (<>
              <div className="rm-admin-card p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-sm text-rm-dark">{tr("Categories")}</h3>
                  <Link href="/studio/categories" className="text-xs text-rm-blue hover:underline">{tr("Manage")}</Link>
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1">
                  {categories.map((c) => (<label key={c.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={categoryIds.includes(c.id)} onChange={() => setCategoryIds((p) => toggle(p, c.id))}/> {c.name}
                    </label>))}
                </div>
                <div className="flex gap-1">
                  <input className="rm-input" placeholder={tr("New category")} value={newCat} onChange={(e) => setNewCat(e.target.value)}/>
                  <button className="rm-btn rm-btn-ghost" onClick={() => addTerm("category")}>{tr("Add")}</button>
                </div>
              </div>

              <div className="rm-admin-card p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-sm text-rm-dark">{tr("Tags")}</h3>
                  <Link href="/studio/tags" className="text-xs text-rm-blue hover:underline">{tr("Manage")}</Link>
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1">
                  {tags.map((t) => (<label key={t.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={tagIds.includes(t.id)} onChange={() => setTagIds((p) => toggle(p, t.id))}/> {t.name}
                    </label>))}
                </div>
                <div className="flex gap-1">
                  <input className="rm-input" placeholder={tr("New tag")} value={newTag} onChange={(e) => setNewTag(e.target.value)}/>
                  <button className="rm-btn rm-btn-ghost" onClick={() => addTerm("tag")}>{tr("Add")}</button>
                </div>
              </div>

              <div className="rm-admin-card p-4 space-y-2">
                <h3 className="font-semibold text-sm text-rm-dark">{tr("Featured image")}</h3>
                {featured ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={featured.url} alt="" className="w-full h-28 object-cover rounded border border-rm-border"/>) : null}
                <button className="rm-btn rm-btn-secondary" onClick={() => setPicker({ kind: "featured" })}>{featured ? tr("Replace") : tr("Set featured image")}</button>
                {featured && <button className="rm-btn rm-btn-ghost" onClick={() => { setFeatured(null); setFeaturedMediaId(null); }}>{tr("Remove")}</button>}
              </div>

              <div className="rm-admin-card p-4 space-y-2">
                <h3 className="font-semibold text-sm text-rm-dark">{tr("Discussion")}</h3>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={commentStatus === "open"} onChange={(e) => setCommentStatus(e.target.checked ? "open" : "closed")}/> {tr("Allow comments")}</label>
              </div>
            </>)}
        </div>
      </div>

      <MediaPicker open={!!picker} onClose={() => setPicker(null)} onSelect={onPick}/>
    </div>);
}
