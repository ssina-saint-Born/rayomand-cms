"use client";

import { useI18n } from "@/components/LanguageProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BLOCK_DEFS, blockLabel, newBlock } from "@/lib/block-defs";
import { RenderBlocks } from "@/lib/blocks";
import { api } from "@/lib/client";
import { mediaReferenceFrom, resolveMediaUrl } from "@/lib/media-references";
import type { LayoutDefinition, LayoutRegion } from "@/lib/modeling/layouts";
import type { Block, Media } from "@/lib/types";
import MediaPicker from "../MediaPicker";
import StructuredBlockFields from "../StructuredBlockFields";
import { Notice, PageHeader } from "../ui";
import { isStructuredBlockType } from "@/lib/structured-blocks";

let regionCounter = 0;
const MACHINE_RE = /^[a-z][a-z0-9_]*$/;
const REGION_ID_RE = /^[a-z][a-z0-9_-]*$/;
function newRegion(): LayoutRegion {
  regionCounter += 1;
  const suffix = `${Date.now().toString(36)}_${regionCounter}`;
  return { id: `region_${suffix}`, machine_name: `region_${suffix}`, label: "New region", blocks: [newBlock("paragraph")] };
}

function BlockFields({ block, onChange, openPicker, layouts }: {
  block: Block;
  onChange: (attrs: Record<string, any>) => void;
  openPicker: () => void;
  layouts: LayoutDefinition[];
}) {
  const { t: tr } = useI18n();
  const a = block.attrs || {};
  const set = (patch: Record<string, any>) => onChange({ ...a, ...patch });
  if (isStructuredBlockType(block.type)) return <StructuredBlockFields block={block} onChange={onChange}/>;
  switch (block.type) {
    case "paragraph":
    case "quote":
    case "pullquote":
    case "verse":
      return <div className="space-y-2">
        <textarea className="rm-input min-h-[80px] resize-y" value={a.text || ""} placeholder={tr("Text")} onChange={(event) => set({ text: event.target.value })}/>
        {block.type === "quote" && <input className="rm-input" placeholder={tr("Citation")} value={a.citation || ""} onChange={(event) => set({ citation: event.target.value })}/>}
      </div>;
    case "heading":
      return <div className="flex gap-2">
        <select className="rm-input w-20" value={a.level || 2} onChange={(event) => set({ level: Number(event.target.value) })}>
          {[1, 2, 3, 4, 5, 6].map((level) => <option key={level} value={level}>{tr("H")}{level}</option>)}
        </select>
        <input className="rm-input" placeholder={tr("Heading")} value={a.text || ""} onChange={(event) => set({ text: event.target.value })}/>
      </div>;
    case "image":
    case "cover":
      return <div className="space-y-2">
        {resolveMediaUrl(a) ? <img src={resolveMediaUrl(a)} alt={a.alt || ""} className="max-h-40 rounded border border-rm-border"/> : null}
        <div className="flex gap-2">
          <button type="button" className="rm-btn rm-btn-secondary" onClick={openPicker}>{resolveMediaUrl(a) ? tr("Replace image") : tr("Select image")}</button>
          {resolveMediaUrl(a) && <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ media_id: null, url: "", visibility: "public" })}>{tr("Remove")}</button>}
        </div>
        {block.type === "image" ? <>
          <input className="rm-input" placeholder={tr("Alt text")} value={a.alt || ""} onChange={(event) => set({ alt: event.target.value })}/>
          <input className="rm-input" placeholder={tr("Caption (optional)")} value={a.caption || ""} onChange={(event) => set({ caption: event.target.value })}/>
        </> : <input className="rm-input" placeholder={tr("Cover text")} value={a.text || ""} onChange={(event) => set({ text: event.target.value })}/>}
      </div>;
    case "gallery": {
      const images: Record<string, any>[] = a.images || [];
      return <div className="space-y-2">
        {images.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {images.map((image, index) => <div key={index} className="border border-rm-border rounded p-1 space-y-1">
            <img src={resolveMediaUrl(image)} alt={image.alt || ""} className="w-full h-20 object-cover rounded"/>
            <input className="rm-input text-xs" placeholder={tr("Alt text")} value={image.alt || ""} onChange={(event) => {
              const next = [...images];
              next[index] = { ...image, alt: event.target.value };
              set({ images: next });
            }}/>
            <button type="button" className="text-xs text-rm-red" onClick={() => set({ images: images.filter((_: Record<string, any>, item: number) => item !== index) })}>{tr("Remove")}</button>
          </div>)}
        </div>}
        <button type="button" className="rm-btn rm-btn-secondary" onClick={openPicker}>{tr("Add image")}</button>
      </div>;
    }
    case "list": {
      const items: string[] = a.items || [""];
      return <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!a.ordered} onChange={(event) => set({ ordered: event.target.checked })}/> {tr("Ordered list")}</label>
        {items.map((item, index) => <div key={index} className="flex gap-2">
          <input className="rm-input" value={item} onChange={(event) => {
            const next = [...items];
            next[index] = event.target.value;
            set({ items: next });
          }}/>
          <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ items: items.filter((_: string, itemIndex: number) => itemIndex !== index) })}>×</button>
        </div>)}
        <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ items: [...items, ""] })}>{tr("+ Add item")}</button>
      </div>;
    }
    case "code":
    case "html":
      return <textarea className="rm-input min-h-[110px] font-mono text-sm" value={block.type === "code" ? a.text || "" : a.html || ""} onChange={(event) => set(block.type === "code" ? { text: event.target.value } : { html: event.target.value })}/>;
    case "separator":
      return <p className="text-sm text-rm-muted">{tr("Separator")}</p>;
    case "spacer":
      return <label className="flex items-center gap-2 text-sm">{tr("Height (px)")}<input type="number" min="0" max="2000" className="rm-input w-28" value={a.height ?? 40} onChange={(event) => set({ height: Number(event.target.value) })}/></label>;
    case "buttons": {
      const buttons: Array<{ text: string; url: string }> = a.buttons || [{ text: "Button", url: "" }];
      return <div className="space-y-2">
        {buttons.map((button, index) => <div key={index} className="flex flex-wrap gap-2">
          <input className="rm-input flex-1 min-w-28" placeholder={tr("Label")} value={button.text} onChange={(event) => {
            const next = [...buttons]; next[index] = { ...button, text: event.target.value }; set({ buttons: next });
          }}/>
          <input className="rm-input flex-1 min-w-40" dir="ltr" placeholder="https://" value={button.url} onChange={(event) => {
            const next = [...buttons]; next[index] = { ...button, url: event.target.value }; set({ buttons: next });
          }}/>
          <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ buttons: buttons.filter((_: any, item: number) => item !== index) })}>×</button>
        </div>)}
        <button type="button" className="rm-btn rm-btn-ghost" onClick={() => set({ buttons: [...buttons, { text: "Button", url: "" }] })}>{tr("+ Add button")}</button>
      </div>;
    }
    case "embed":
      return <input className="rm-input" dir="ltr" placeholder="https://…" value={a.url || ""} onChange={(event) => set({ url: event.target.value })}/>;
    case "layout": {
      const selected = layouts.find((item) => item.id === Number(a.layout_id))
        || layouts.find((item) => item.machine_name === a.machine_name);
      return <label className="block text-sm space-y-1">
        <span className="font-semibold text-rm-dark">{tr("Reusable layout")}</span>
        <select className="rm-input" value={selected?.id || ""} onChange={(event) => {
          const target = layouts.find((item) => item.id === Number(event.target.value));
          set({ layout_id: target?.id ?? null, machine_name: target?.machine_name || "" });
        }}>
          <option value="">{tr("Missing layout")}</option>
          {layouts.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <span className="block text-xs text-rm-muted">{tr("Changes to this layout appear wherever it is used.")}</span>
      </label>;
    }
    case "section": {
      const selected = layouts.find((item) => item.id === Number(a.layout_id))
        || layouts.find((item) => item.machine_name === a.machine_name);
      const region = selected?.regions.find((item) => item.id === a.section_id)
        || selected?.regions.find((item) => item.machine_name === a.section_machine_name);
      return <div className="text-sm space-y-2">
        <div className="font-semibold text-rm-dark">{tr("Reusable section")}</div>
        <select className="rm-input" value={selected?.id || ""} onChange={(event) => {
          const target = layouts.find((item) => item.id === Number(event.target.value));
          const firstRegion = target?.regions[0];
          set({
            layout_id: target?.id ?? null,
            machine_name: target?.machine_name || "",
            section_id: firstRegion?.id || "",
            section_machine_name: firstRegion?.machine_name || "",
          });
        }}>
          <option value="">{tr("Missing layout")}</option>
          {layouts.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <select className="rm-input" value={region?.id || ""} disabled={!selected} onChange={(event) => {
          const target = selected?.regions.find((item) => item.id === event.target.value);
          set({ section_id: target?.id || "", section_machine_name: target?.machine_name || "" });
        }}>
          <option value="">{tr("Reusable section")}</option>
          {selected?.regions.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <p className="text-xs text-rm-muted">{tr("Changes to this layout appear wherever it is used.")}</p>
      </div>;
    }
    default:
      return <p className="text-sm text-rm-muted">{tr("Unsupported block.")}</p>;
  }
}

export default function LayoutEditor({ layout }: { layout?: LayoutDefinition }) {
  const { t: tr } = useI18n();
  const router = useRouter();
  const [machineName, setMachineName] = useState(layout?.machine_name || "");
  const [label, setLabel] = useState(layout?.label || "");
  const [description, setDescription] = useState(layout?.description || "");
  const [regions, setRegions] = useState<LayoutRegion[]>(() => layout?.regions.length ? layout.regions : [newRegion()]);
  const [layouts, setLayouts] = useState<LayoutDefinition[]>([]);
  const [picker, setPicker] = useState<{ regionId: string; blockId: string; kind: "block" | "gallery" } | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  useEffect(() => {
    let active = true;
    api<LayoutDefinition[]>("/api/modeling/layouts").then((items) => {
      if (active) setLayouts(items);
    }).catch(() => { if (active) setLayouts([]); });
    return () => { active = false; };
  }, []);

  function updateRegion(id: string, patch: Partial<LayoutRegion>) {
    setRegions((current) => current.map((region) => region.id === id ? { ...region, ...patch } : region));
  }
  function updateBlock(regionId: string, blockId: string, attrs: Record<string, any>) {
    setRegions((current) => current.map((region) => region.id === regionId ? {
      ...region, blocks: region.blocks.map((block) => block.id === blockId ? { ...block, attrs } : block),
    } : region));
  }
  function addBlock(regionId: string, type: string) {
    setRegions((current) => current.map((region) => region.id === regionId ? { ...region, blocks: [...region.blocks, newBlock(type)] } : region));
  }
  function insertLayout(regionId: string, target: LayoutDefinition, section?: LayoutRegion) {
    const block = newBlock(section ? "section" : "layout");
    block.attrs = section ? {
      layout_id: target.id,
      machine_name: target.machine_name,
      section_id: section.id,
      section_machine_name: section.machine_name,
    } : { layout_id: target.id, machine_name: target.machine_name };
    setRegions((current) => current.map((region) => region.id === regionId ? { ...region, blocks: [...region.blocks, block] } : region));
  }
  function moveBlock(regionId: string, blockId: string, direction: -1 | 1) {
    setRegions((current) => current.map((region) => {
      if (region.id !== regionId) return region;
      const index = region.blocks.findIndex((block) => block.id === blockId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= region.blocks.length) return region;
      const blocks = [...region.blocks];
      [blocks[index], blocks[target]] = [blocks[target], blocks[index]];
      return { ...region, blocks };
    }));
  }
  function onPick(media: Media) {
    if (!picker) return;
    const reference = mediaReferenceFrom(media);
    setRegions((current) => current.map((region) => {
      if (region.id !== picker.regionId) return region;
      return { ...region, blocks: region.blocks.map((block) => {
        if (block.id !== picker.blockId) return block;
        return { ...block, attrs: picker.kind === "gallery"
          ? { ...block.attrs, images: [...(block.attrs.images || []), reference] }
          : { ...block.attrs, ...reference } };
      }) };
    }));
    setPicker(null);
  }
  async function save() {
    setSaving(true); setError("");
    try {
      const payload = { machine_name: machineName, label, description, regions };
      const saved = await api<LayoutDefinition>(layout ? `/api/modeling/layouts/${layout.id}` : "/api/modeling/layouts", {
        method: layout ? "PATCH" : "POST", body: JSON.stringify(payload),
      });
      router.push(`/studio/layouts/${saved.id}`);
      router.refresh();
    } catch (cause: any) { setError(cause.message); setSaving(false); }
  }
  async function remove() {
    if (!layout || !confirm(tr("Delete this layout? Existing references will no longer render."))) return;
    setDeleting(true); setError("");
    try {
      await api(`/api/modeling/layouts/${layout.id}`, { method: "DELETE" });
      router.push("/studio/layouts"); router.refresh();
    } catch (cause: any) { setError(cause.message); setDeleting(false); }
  }
  const previewLayout: LayoutDefinition = {
    id: layout?.id || 0, machine_name: machineName || "preview", label: label || "Preview", description,
    regions, created_at: layout?.created_at || "", updated_at: layout?.updated_at || "",
  };
  const previewLayouts = [previewLayout, ...layouts.filter((item) => item.id !== previewLayout.id)];
  const reusableLayouts = layouts.filter((item) => item.id !== layout?.id);
  const machineInvalid = !!machineName && !MACHINE_RE.test(machineName);

  return <div>
    <PageHeader title={layout ? tr("Edit layout") : tr("Create layout")} action={<div className="flex flex-wrap gap-2">
      <Link className="rm-btn rm-btn-ghost" href="/studio/layouts">{tr("Cancel")}</Link>
      {layout && <button className="rm-btn rm-btn-danger" disabled={deleting} onClick={() => void remove()}>{tr("Delete")}</button>}
      <button className="rm-btn rm-btn-primary" disabled={saving || deleting} onClick={() => void save()}>{saving ? tr("Saving…") : tr("Save")}</button>
    </div>}/>
    {error && <div ref={errorRef} role="alert"><Notice type="error">{tr(error)}</Notice></div>}
    <div className="rm-admin-card p-4 grid gap-4 md:grid-cols-3 mb-4">
      <label className="block text-xs text-rm-muted">{tr("Label")}<input className="rm-input mt-1" value={label} onChange={(event) => setLabel(event.target.value)}/></label>
      <label className="block text-xs text-rm-muted">{tr("Machine name")}<input className="rm-input mt-1" dir="ltr" pattern="[a-z][a-z0-9_]*" value={machineName} onChange={(event) => setMachineName(event.target.value.toLowerCase())} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={machineInvalid || undefined}/>{machineInvalid && <span className="block text-xs text-rm-red mt-1" role="alert">{tr("Use lowercase letters, numbers and underscores.")}</span>}</label>
      <label className="block text-xs text-rm-muted">{tr("Description")}<input className="rm-input mt-1" value={description} onChange={(event) => setDescription(event.target.value)}/></label>
    </div>
    <div className="flex items-center justify-between mb-3">
      <h2 className="font-semibold text-rm-dark">{tr("Regions")}</h2>
      <div className="flex gap-2">
        <button className="rm-btn rm-btn-secondary" onClick={() => setPreview((value) => !value)}>{preview ? tr("Edit") : tr("Preview")}</button>
        <button className="rm-btn rm-btn-secondary" onClick={() => setRegions((current) => [...current, newRegion()])}>{tr("Add region")}</button>
      </div>
    </div>
    {preview ? <div className="rm-admin-card p-5">
      {regions.map((region) => <section key={region.id} className="mb-6 last:mb-0">
        <h3 className="text-sm font-semibold text-rm-muted mb-2">{region.label}</h3>
        <RenderBlocks blocks={region.blocks} layouts={previewLayouts} visited={new Set([`layout:${previewLayout.id}`])}/>
      </section>)}
    </div> : <div className="space-y-4">
      {regions.map((region, regionIndex) => <section key={region.id} className="rm-admin-card p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-xs text-rm-muted flex-1 min-w-40">{tr("Region label")}<input className="rm-input mt-1" value={region.label} onChange={(event) => updateRegion(region.id, { label: event.target.value })}/></label>
          <label className="block text-xs text-rm-muted flex-1 min-w-40">{tr("Region machine name")}<input className="rm-input mt-1" dir="ltr" value={region.machine_name} onChange={(event) => updateRegion(region.id, { machine_name: event.target.value.toLowerCase() })} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={!!region.machine_name && !MACHINE_RE.test(region.machine_name) || undefined}/></label>
          <label className="block text-xs text-rm-muted w-40">{tr("Region ID")}<input className="rm-input mt-1" dir="ltr" value={region.id} onChange={(event) => updateRegion(region.id, { id: event.target.value })} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={!!region.id && !REGION_ID_RE.test(region.id) || undefined}/></label>
          <button className="rm-btn rm-btn-ghost" disabled={regions.length === 1} onClick={() => setRegions((current) => current.filter((item) => item.id !== region.id))}>{tr("Remove region")}</button>
        </div>
        {layout?.id && <p className="text-xs text-rm-muted">{tr("Changing a region ID can break existing section block references.")}</p>}
        <div className="space-y-3">
          {region.blocks.map((block, blockIndex) => <div key={block.id} className="border border-rm-border rounded p-3">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-rm-dark">{tr(blockLabel(block.type))}</span>
              <div className="flex gap-1">
                <button type="button" className="rm-btn rm-btn-ghost" disabled={blockIndex === 0} onClick={() => moveBlock(region.id, block.id, -1)}>↑</button>
                <button type="button" className="rm-btn rm-btn-ghost" disabled={blockIndex === region.blocks.length - 1} onClick={() => moveBlock(region.id, block.id, 1)}>↓</button>
                <button type="button" className="rm-btn rm-btn-ghost text-rm-red" onClick={() => updateRegion(region.id, { blocks: region.blocks.filter((item) => item.id !== block.id) })}>{tr("Remove")}</button>
              </div>
            </div>
            <BlockFields block={block} layouts={layouts} onChange={(attrs) => updateBlock(region.id, block.id, attrs)} openPicker={() => setPicker({ regionId: region.id, blockId: block.id, kind: block.type === "gallery" ? "gallery" : "block" })}/>
          </div>)}
        </div>
        <div className="flex flex-wrap gap-2 border-t border-rm-border pt-3">
          {BLOCK_DEFS.filter((definition) => definition.type !== "layout" && definition.type !== "section").map((definition) => (
            <button key={definition.type} type="button" className="rm-btn rm-btn-ghost text-xs" onClick={() => addBlock(region.id, definition.type)}>+ {tr(definition.label)}</button>
          ))}
        </div>
        <div className="border-t border-rm-border pt-3 space-y-2">
          <div className="text-xs font-semibold text-rm-dark">{tr("Reusable layouts")}</div>
          {reusableLayouts.length === 0 ? <p className="text-xs text-rm-muted">{tr("No layouts yet.")}</p> : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {reusableLayouts.map((target) => <div key={target.id} className="border border-rm-border rounded p-2 space-y-1">
                <button type="button" className="text-start w-full text-xs font-semibold text-rm-blue hover:underline" onClick={() => insertLayout(region.id, target)}>{tr("Insert layout")}: {target.label}</button>
                <div className="flex flex-wrap gap-1">
                  {target.regions.map((section) => <button key={section.id} type="button" className="ry-badge text-[11px]" title={tr("Insert section")} onClick={() => insertLayout(region.id, target, section)}>{section.label}</button>)}
                </div>
              </div>)}
            </div>
          )}
        </div>
        <span className="sr-only">{regionIndex + 1}</span>
      </section>)}
    </div>}
    <MediaPicker open={!!picker} onClose={() => setPicker(null)} onSelect={onPick}/>
  </div>;
}
