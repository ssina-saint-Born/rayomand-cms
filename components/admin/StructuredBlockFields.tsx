"use client";

import React, { useState } from "react";
import { useI18n } from "@/components/LanguageProvider";
import { api } from "@/lib/client";
import type { Block, RelatedContentItem } from "@/lib/types";
import {
  safeMediaUrlValue, safeWebUrl, validateStructuredBlock,
} from "@/lib/structured-blocks";

interface StructuredBlockFieldsProps {
  block: Block;
  onChange: (attrs: Record<string, any>) => void;
}

interface EntitySearchResult {
  id: number;
  title: string;
  type: "post" | "page";
  url: string;
}

function RelatedEntityRow({ item, index, onChange, onRemove }: {
  item: RelatedContentItem;
  index: number;
  onChange: (item: RelatedContentItem) => void;
  onRemove: () => void;
}) {
  const { t: tr } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<EntitySearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const kind = item.kind || (item.entity_id != null ? "entity" : "link");

  async function search() {
    if (!query.trim()) return;
    setLoading(true);
    setError("");
    try {
      const response = await api<{ items: EntitySearchResult[] }>(`/api/content/search?search=${encodeURIComponent(query.trim())}`);
      setResults(response.items || []);
    } catch (cause: any) {
      setError(cause.message);
      setResults([]);
    }
    setLoading(false);
  }

  return (
    <div className="rounded border border-rm-border p-3 space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-rm-muted">{tr("Row")} {index + 1}</span>
        <select className="rm-input ms-auto w-40" value={kind} onChange={(event) => onChange({
          ...item,
          kind: event.target.value as "entity" | "link",
          entity_type: item.entity_type || "post",
          entity_id: kind === "entity" ? item.entity_id : null,
        })}>
          <option value="link">{tr("Title and URL")}</option>
          <option value="entity">{tr("Entity reference")}</option>
        </select>
        <button type="button" className="rm-btn rm-btn-ghost" aria-label={tr("Remove row")} onClick={onRemove}>×</button>
      </div>
      {kind === "entity" ? (
        <div className="space-y-2">
          <select className="rm-input w-32" value={item.entity_type || "post"} onChange={(event) => onChange({ ...item, entity_type: event.target.value as "post" | "page", entity_id: null, title: "" })}>
            <option value="post">{tr("Post")}</option>
            <option value="page">{tr("Page")}</option>
          </select>
          {item.entity_id ? <p className="text-sm text-rm-dark">{item.title || `${tr("Entity")} #${item.entity_id}`}</p> : null}
          <div className="flex gap-2">
            <input className="rm-input" value={query} placeholder={tr("Search published content")} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void search(); } }}/>
            <button type="button" className="rm-btn rm-btn-secondary" disabled={loading || !query.trim()} onClick={() => void search()}>{loading ? tr("Searching…") : tr("Search")}</button>
          </div>
          {error ? <p className="text-xs text-rm-red">{tr(error)}</p> : null}
          {results.length > 0 ? <div className="max-h-40 overflow-y-auto rounded border border-rm-border">
            {results.filter((result) => !item.entity_type || result.type === item.entity_type).map((result) => (
              <button key={`${result.type}:${result.id}`} type="button" className="block w-full px-3 py-2 text-start text-sm hover:bg-rm-gray" onClick={() => {
                onChange({ ...item, kind: "entity", entity_type: result.type, entity_id: result.id, title: result.title, url: "" });
                setResults([]);
                setQuery("");
              }}>
                {result.title} <span className="text-xs text-rm-muted">({tr(result.type)})</span>
              </button>
            ))}
          </div> : null}
          <p className="text-xs text-rm-muted">{tr("Only published entities that the current visitor can view will appear publicly.")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          <input className="rm-input" placeholder={tr("Title")} value={item.title || ""} onChange={(event) => onChange({ ...item, title: event.target.value })}/>
          <input className="rm-input" dir="ltr" type="url" placeholder="https:// or /read/…" value={item.url || ""} onChange={(event) => onChange({ ...item, url: event.target.value })}/>
          {item.url && !safeWebUrl(item.url) ? <p className="text-xs text-rm-red">{tr("Use an HTTP(S) or root-relative URL.")}</p> : null}
        </div>
      )}
    </div>
  );
}

export default function StructuredBlockFields({ block, onChange }: StructuredBlockFieldsProps) {
  const { t: tr } = useI18n();
  const attrs = block.attrs || {};
  const set = (patch: Record<string, any>) => onChange({ ...attrs, ...patch });
  const errors = validateStructuredBlock(block);

  if (block.type === "faq") {
    const items: Array<{ question: string; answer: string }> = Array.isArray(attrs.items) ? attrs.items : [];
    const update = (index: number, patch: Partial<{ question: string; answer: string }>) => {
      const next = [...items];
      next[index] = { ...next[index], ...patch };
      set({ items: next });
    };
    return <div className="space-y-3">
      <input className="rm-input" placeholder={tr("FAQ heading")} value={attrs.title || ""} onChange={(event) => set({ title: event.target.value })}/>
      {items.map((item, index) => <div key={index} className="rounded border border-rm-border p-3 space-y-2">
        <div className="flex items-center justify-between"><span className="text-xs font-semibold text-rm-muted">{tr("Question")} {index + 1}</span><button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ items: items.filter((_: any, row: number) => row !== index) })}>{tr("Remove")}</button></div>
        <input className="rm-input" placeholder={tr("Question")} value={item.question || ""} onChange={(event) => update(index, { question: event.target.value })}/>
        <textarea className="rm-input min-h-[80px]" placeholder={tr("Answer")} value={item.answer || ""} onChange={(event) => update(index, { answer: event.target.value })}/>
      </div>)}
      <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ items: [...items, { question: "", answer: "" }] })}>{tr("+ Add question")}</button>
      {errors.length ? <p className="text-xs text-rm-red">{tr(errors[0])}</p> : null}
    </div>;
  }

  if (block.type === "howto") {
    const steps: Array<{ title: string; text: string; image: string }> = Array.isArray(attrs.steps) ? attrs.steps : [];
    const update = (index: number, patch: Partial<{ title: string; text: string; image: string }>) => {
      const next = [...steps];
      next[index] = { ...next[index], ...patch };
      set({ steps: next });
    };
    return <div className="space-y-3">
      <input className="rm-input" placeholder={tr("How-to title")} value={attrs.title || ""} onChange={(event) => set({ title: event.target.value })}/>
      <textarea className="rm-input min-h-[70px]" placeholder={tr("Description")} value={attrs.description || ""} onChange={(event) => set({ description: event.target.value })}/>
      <input className="rm-input" dir="ltr" placeholder="PT30M" value={attrs.duration || ""} onChange={(event) => set({ duration: event.target.value })} aria-label={tr("Duration (ISO 8601)")}/>
      <p className="text-xs text-rm-muted">{tr("Optional duration, for example PT30M or P1DT2H.")}</p>
      {steps.map((step, index) => {
        const image = safeMediaUrlValue(step.image);
        return <div key={index} className="rounded border border-rm-border p-3 space-y-2">
          <div className="flex items-center justify-between"><span className="text-xs font-semibold text-rm-muted">{tr("Step")} {index + 1}</span><button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ steps: steps.filter((_: any, row: number) => row !== index) })}>{tr("Remove")}</button></div>
          <input className="rm-input" placeholder={tr("Step title")} value={step.title || ""} onChange={(event) => update(index, { title: event.target.value })}/>
          <textarea className="rm-input min-h-[80px]" placeholder={tr("Step text")} value={step.text || ""} onChange={(event) => update(index, { text: event.target.value })}/>
          <input className="rm-input" dir="ltr" type="url" placeholder={tr("Image URL (optional)")} value={step.image || ""} onChange={(event) => update(index, { image: event.target.value })}/>
          {image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt={step.title || ""} className="max-h-32 rounded border border-rm-border"/>
          ) : null}
        </div>;
      })}
      <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ steps: [...steps, { title: "", text: "", image: "" }] })}>{tr("+ Add step")}</button>
      {errors.length ? <p className="text-xs text-rm-red">{tr(errors[0])}</p> : null}
    </div>;
  }

  if (block.type === "related") {
    const items: RelatedContentItem[] = Array.isArray(attrs.items) ? attrs.items : [];
    return <div className="space-y-3">
      <input className="rm-input" placeholder={tr("Related content heading")} value={attrs.title || ""} onChange={(event) => set({ title: event.target.value })}/>
      {items.map((item, index) => <RelatedEntityRow key={index} item={item} index={index} onChange={(next) => {
        const nextItems = [...items];
        nextItems[index] = next;
        set({ items: nextItems });
      }} onRemove={() => set({ items: items.filter((_: RelatedContentItem, row: number) => row !== index) })}/>)}
      <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ items: [...items, { kind: "link", title: "", url: "" }] })}>{tr("+ Add related content")}</button>
      {errors.length ? <p className="text-xs text-rm-red">{tr(errors[0])}</p> : null}
    </div>;
  }

  if (block.type === "siblings") {
    return <div className="space-y-3">
      <input className="rm-input" placeholder={tr("Heading")} value={attrs.title || ""} onChange={(event) => set({ title: event.target.value })}/>
      <select className="rm-input" value={attrs.mode || "auto"} onChange={(event) => set({ mode: event.target.value })}>
        <option value="auto">{tr("Automatic: siblings for posts, subpages for pages")}</option>
        <option value="siblings">{tr("Sibling content")}</option>
        <option value="children">{tr("Subpages")}</option>
      </select>
      <p className="text-xs text-rm-muted">{tr("Uses the existing parent relationship. Only published entities that the current visitor can view are listed.")}</p>
      {errors.length ? <p className="text-xs text-rm-red">{tr(errors[0])}</p> : null}
    </div>;
  }

  if (block.type === "reading_time") {
    return <p className="text-sm text-rm-muted">{tr("Calculated automatically from the title and full block content at 200 words per minute.")}</p>;
  }

  if (block.type === "video") {
    return <div className="space-y-3">
      <input className="rm-input" placeholder={tr("Video title (required)")} value={attrs.title || ""} onChange={(event) => set({ title: event.target.value })}/>
      <input className="rm-input" dir="ltr" type="url" placeholder="https://…" value={attrs.url || ""} onChange={(event) => set({ url: event.target.value })}/>
      <textarea className="rm-input min-h-[70px]" placeholder={tr("Caption (optional)")} value={attrs.caption || ""} onChange={(event) => set({ caption: event.target.value })}/>
      <p className="text-xs text-rm-muted">{tr("Use an HTTPS YouTube or Vimeo URL. Other valid HTTPS video links render as a safe link.")}</p>
      {errors.length ? <p className="text-xs text-rm-red">{tr(errors[0])}</p> : null}
    </div>;
  }

  if (block.type === "location") {
    const fields: Array<[keyof typeof attrs, string]> = [
      ["name", tr("Place name")], ["address", tr("Street address")], ["locality", tr("City / locality")],
      ["region", tr("Region / state")], ["postal_code", tr("Postal code")], ["country", tr("Country")],
    ];
    return <div className="space-y-3">
      {fields.map(([key, label]) => <input key={key} className="rm-input" aria-label={label} placeholder={label} value={attrs[key] || ""} onChange={(event) => set({ [key]: event.target.value })}/>)}
      <div className="grid grid-cols-2 gap-2">
        <input className="rm-input" type="number" step="any" min="-90" max="90" placeholder={tr("Latitude")} aria-label={tr("Latitude")} value={attrs.latitude ?? ""} onChange={(event) => set({ latitude: event.target.value })}/>
        <input className="rm-input" type="number" step="any" min="-180" max="180" placeholder={tr("Longitude")} aria-label={tr("Longitude")} value={attrs.longitude ?? ""} onChange={(event) => set({ longitude: event.target.value })}/>
      </div>
      <p className="text-xs text-rm-muted">{tr("Coordinates are optional. The map link is generated from validated coordinates or the address.")}</p>
      {errors.length ? <p className="text-xs text-rm-red">{tr(errors[0])}</p> : null}
    </div>;
  }

  return null;
}
