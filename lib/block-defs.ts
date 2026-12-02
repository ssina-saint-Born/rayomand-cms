import type { Block } from "./types";

export interface BlockDef {
  type: string;
  label: string;
  icon: string;
  keywords: string[];
  defaults: Record<string, any>;
}

export const BLOCK_DEFS: BlockDef[] = [
  { type: "paragraph", label: "Paragraph", icon: "¶", keywords: ["text"], defaults: { text: "" } },
  { type: "heading", label: "Heading", icon: "H", keywords: ["title", "h2"], defaults: { text: "", level: 2 } },
  { type: "image", label: "Image", icon: "▣", keywords: ["photo", "picture"], defaults: { media_id: null, url: "", alt: "", caption: "", visibility: "public" } },
  { type: "gallery", label: "Gallery", icon: "▦", keywords: ["images"], defaults: { images: [] } },
  { type: "list", label: "List", icon: "≣", keywords: ["bullet", "ul", "ol"], defaults: { ordered: false, items: [""] } },
  { type: "quote", label: "Quote", icon: "❝", keywords: ["blockquote"], defaults: { text: "", citation: "" } },
  { type: "pullquote", label: "Pullquote", icon: "❞", keywords: [], defaults: { text: "" } },
  { type: "code", label: "Code", icon: "</>", keywords: ["pre"], defaults: { text: "" } },
  { type: "verse", label: "Verse", icon: "V", keywords: ["poetry"], defaults: { text: "" } },
  { type: "separator", label: "Separator", icon: "—", keywords: ["hr", "divider"], defaults: {} },
  { type: "spacer", label: "Spacer", icon: "↕", keywords: ["gap"], defaults: { height: 40 } },
  { type: "html", label: "Custom HTML", icon: "<>", keywords: ["embed"], defaults: { html: "" } },
  { type: "buttons", label: "Buttons", icon: "▢", keywords: ["link", "cta"], defaults: { buttons: [{ text: "Button", url: "" }] } },
  { type: "cover", label: "Cover", icon: "▧", keywords: ["banner"], defaults: { media_id: null, url: "", text: "", visibility: "public" } },
  { type: "embed", label: "Embed", icon: "⧉", keywords: ["video", "url"], defaults: { url: "" } },
  { type: "faq", label: "FAQ", icon: "?", keywords: ["questions", "answers", "discovery"], defaults: { title: "Frequently asked questions", items: [{ question: "", answer: "" }] } },
  { type: "howto", label: "How-to", icon: "☷", keywords: ["steps", "guide", "instructions"], defaults: { title: "", description: "", duration: "", steps: [{ title: "", text: "", image: "" }] } },
  { type: "related", label: "Related content", icon: "↗", keywords: ["related", "entity", "links"], defaults: { title: "Related content", items: [{ kind: "link", title: "", url: "" }] } },
  { type: "siblings", label: "Siblings & subpages", icon: "⑂", keywords: ["pages", "hierarchy", "children"], defaults: { title: "Siblings & subpages", mode: "auto" } },
  { type: "reading_time", label: "Reading time", icon: "◷", keywords: ["minutes", "estimate"], defaults: {} },
  { type: "video", label: "Video", icon: "▶", keywords: ["youtube", "vimeo", "watch"], defaults: { title: "", url: "", caption: "" } },
  { type: "location", label: "Location", icon: "⌖", keywords: ["address", "map", "place"], defaults: { name: "", address: "", locality: "", region: "", postal_code: "", country: "", latitude: "", longitude: "" } },
  { type: "layout", label: "Reusable layout", icon: "▤", keywords: ["template", "regions"], defaults: { layout_id: null, machine_name: "" } },
  { type: "section", label: "Reusable section", icon: "▥", keywords: ["region", "template"], defaults: { layout_id: null, machine_name: "", section_id: "", section_machine_name: "" } },
];

let counter = 0;
export function newBlock(type: string): Block {
  const def = BLOCK_DEFS.find((d) => d.type === type) || BLOCK_DEFS[0];
  counter += 1;
  return {
    id: `blk_${Date.now().toString(36)}_${counter}`,
    type: def.type,
    attrs: JSON.parse(JSON.stringify(def.defaults)),
  };
}

export function blockLabel(type: string): string {
  return BLOCK_DEFS.find((d) => d.type === type)?.label || type;
}