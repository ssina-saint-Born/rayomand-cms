import type { Block } from "./types";

export const STRUCTURED_BLOCK_TYPES = [
  "faq", "howto", "related", "siblings", "reading_time", "video", "location",
] as const;

export type StructuredBlockType = typeof STRUCTURED_BLOCK_TYPES[number];
export type RelatedEntityType = "post" | "page";

export interface ResolvedBlockLink {
  title: string;
  url: string;
}

/** One slot per authored row; null means an entity reference was not publicly readable. */
export type ResolvedBlockLinks = Record<string, Array<ResolvedBlockLink | null>>;

const STRUCTURED_TYPES = new Set<string>(STRUCTURED_BLOCK_TYPES);
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const MEDIA_PROTOCOLS = new Set(["http:", "https:"]);
const RELATED_ENTITY_TYPES = new Set(["post", "page"]);
const ISO_DURATION = /^P(?=\d|T\d)(?:\d+(?:\.\d+)?W)?(?:\d+(?:\.\d+)?D)?(?:T(?=\d)(?:\d+(?:\.\d+)?H)?(?:\d+(?:\.\d+)?M)?(?:\d+(?:\.\d+)?S)?)?$/;

export function isStructuredBlockType(type: unknown): type is StructuredBlockType {
  return typeof type === "string" && STRUCTURED_TYPES.has(type);
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function decodeUrlEntities(value: string): string {
  let decoded = value;
  for (let pass = 0; pass < 3; pass++) {
    decoded = decoded
      .replace(/&#(\d+);?/gi, (entity, code: string) => {
        const point = Number(code);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
          ? String.fromCodePoint(point) : entity;
      })
      .replace(/&#x([0-9a-f]+);?/gi, (entity, code: string) => {
        const point = Number.parseInt(code, 16);
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
          ? String.fromCodePoint(point) : entity;
      })
      .replace(/&(colon|tab|newline);/gi, (entity, name: string) => {
        if (name.toLowerCase() === "colon") return ":";
        if (name.toLowerCase() === "tab") return "\t";
        if (name.toLowerCase() === "newline") return "\n";
        return entity;
      });
  }
  return decoded;
}

function decodedUrl(value: string): string {
  let decoded = decodeUrlEntities(value);
  for (let pass = 0; pass < 2; pass++) {
    try { decoded = decodeURIComponent(decoded); }
    catch { break; }
  }
  return decoded;
}

/** Accept web URLs and safe link schemes, rejecting encoded/obfuscated schemes. */
export function safeBlockUrl(value: unknown, media = false): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!url || /[\\\u0000-\u0020\u007f-\u009f]/.test(url)) return null;
  const decoded = decodedUrl(url);
  if (/[\\\u0000-\u0020\u007f-\u009f]/.test(decoded) || decoded.startsWith("//")) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(decoded)?.[1].toLowerCase();
  if (scheme) {
    if (!(media ? MEDIA_PROTOCOLS : LINK_PROTOCOLS).has(`${scheme}:`)) return null;
    try {
      const parsed = new URL(decoded);
      if (!(media ? MEDIA_PROTOCOLS : LINK_PROTOCOLS).has(parsed.protocol)) return null;
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.hostname) return null;
    } catch { return null; }
  }
  return url;
}

/** Related-content links allow HTTPS/HTTP or root-relative CMS paths only. */
export function safeWebUrl(value: unknown): string | null {
  const candidate = safeBlockUrl(value);
  if (!candidate) return null;
  const decoded = decodedUrl(candidate);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(decoded)?.[1].toLowerCase();
  if (scheme) {
    if (scheme !== "http" && scheme !== "https") return null;
    try {
      const parsed = new URL(decoded);
      if (parsed.username || parsed.password) return null;
    } catch { return null; }
    return candidate;
  }
  return candidate.startsWith("/") ? candidate : null;
}

export function safeMediaUrlValue(value: unknown): string | null {
  return safeBlockUrl(value, true);
}

export function safeHttpsUrl(value: unknown): string | null {
  const candidate = safeBlockUrl(value, true);
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch { return null; }
}

export interface VideoEmbed {
  src: string;
  provider: "YouTube" | "Vimeo";
}

/** Only known HTTPS embed endpoints become iframe sources; arbitrary HTML/hosts never do. */
export function videoEmbedUrl(value: unknown): VideoEmbed | null {
  const href = safeHttpsUrl(value);
  if (!href) return null;
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  const youtubeHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
  if (youtubeHosts.has(host)) {
    let id = "";
    if (host === "youtu.be") id = segments[0] || "";
    else if (url.pathname.startsWith("/embed/")) id = segments[1] || "";
    else if (url.pathname === "/watch") id = url.searchParams.get("v") || "";
    if (/^[a-z0-9_-]{11}$/i.test(id)) {
      return { src: `https://www.youtube-nocookie.com/embed/${id}?rel=0`, provider: "YouTube" };
    }
  }
  if (host === "vimeo.com" || host === "www.vimeo.com" || host === "player.vimeo.com") {
    const id = host === "player.vimeo.com" && segments[0] === "video" ? segments[1] : segments[0];
    if (id && /^\d+$/.test(id) && Number(id) > 0) {
      return { src: `https://player.vimeo.com/video/${id}?dnt=1`, provider: "Vimeo" };
    }
  }
  return null;
}

export function isIsoDuration(value: unknown): value is string {
  return typeof value === "string" && ISO_DURATION.test(value.trim());
}

export function formatIsoDuration(value: string): string {
  const match = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value.trim());
  if (!match) return value;
  const labels = ["week", "day", "hour", "minute", "second"];
  const parts = match.slice(1).map((amount, index) => amount ? `${amount} ${labels[index]}${Number(amount) === 1 ? "" : "s"}` : "").filter(Boolean);
  return parts.join(" ") || value;
}

export const READING_WORDS_PER_MINUTE = 200;

export function countWords(value: unknown): number {
  if (typeof value !== "string" || !value.trim()) return 0;
  return value.trim().split(/\s+/u).length;
}

export function estimateReadingMinutes(value: unknown, wordsPerMinute = READING_WORDS_PER_MINUTE): number {
  const words = countWords(value);
  if (!words) return 0;
  const speed = Number.isFinite(wordsPerMinute) && wordsPerMinute > 0 ? wordsPerMinute : READING_WORDS_PER_MINUTE;
  return Math.max(1, Math.ceil(words / speed));
}

export function formatReadingTime(minutes: number): string {
  return `${minutes} min read`;
}

function optionalString(attrs: Record<string, any>, key: string, path: string, max: number, errors: string[]): void {
  if (attrs[key] !== undefined && typeof attrs[key] !== "string") errors.push(`${path}: ${key} must be text.`);
  else if (typeof attrs[key] === "string" && attrs[key].length > max) errors.push(`${path}: ${key} is too long.`);
}

function validateFaq(attrs: Record<string, any>, path: string, errors: string[]): void {
  optionalString(attrs, "title", path, 200, errors);
  if (!Array.isArray(attrs.items)) errors.push(`${path}: items must be an array.`);
  else attrs.items.forEach((item: unknown, index: number) => {
    const itemPath = `${path}: item ${index + 1}`;
    if (!isRecord(item)) { errors.push(`${itemPath} must be an object.`); return; }
    optionalString(item, "question", itemPath, 500, errors);
    optionalString(item, "answer", itemPath, 5000, errors);
  });
}

function validateHowTo(attrs: Record<string, any>, path: string, errors: string[]): void {
  optionalString(attrs, "title", path, 200, errors);
  optionalString(attrs, "description", path, 5000, errors);
  optionalString(attrs, "duration", path, 40, errors);
  if (attrs.duration && !isIsoDuration(attrs.duration)) errors.push(`${path}: duration must use ISO 8601, for example PT30M.`);
  if (!Array.isArray(attrs.steps)) errors.push(`${path}: steps must be an array.`);
  else attrs.steps.forEach((step: unknown, index: number) => {
    const stepPath = `${path}: step ${index + 1}`;
    if (!isRecord(step)) { errors.push(`${stepPath} must be an object.`); return; }
    optionalString(step, "title", stepPath, 300, errors);
    optionalString(step, "text", stepPath, 10000, errors);
    optionalString(step, "image", stepPath, 2048, errors);
    if (step.image && !safeMediaUrlValue(step.image)) errors.push(`${stepPath}: image must be a safe HTTP(S) or relative URL.`);
  });
}

function validateRelated(attrs: Record<string, any>, path: string, errors: string[]): void {
  optionalString(attrs, "title", path, 200, errors);
  if (!Array.isArray(attrs.items)) errors.push(`${path}: items must be an array.`);
  else attrs.items.forEach((item: unknown, index: number) => {
    const itemPath = `${path}: item ${index + 1}`;
    if (!isRecord(item)) { errors.push(`${itemPath} must be an object.`); return; }
    optionalString(item, "title", itemPath, 300, errors);
    optionalString(item, "url", itemPath, 2048, errors);
    const kind = item.kind || (item.entity_id != null ? "entity" : "link");
    if (kind !== "entity" && kind !== "link") errors.push(`${itemPath}: invalid row type.`);
    if (kind === "entity") {
      if (typeof item.entity_type !== "string" || !RELATED_ENTITY_TYPES.has(item.entity_type)) errors.push(`${itemPath}: invalid entity type.`);
      if (!Number.isSafeInteger(item.entity_id) || item.entity_id <= 0) errors.push(`${itemPath}: invalid entity id.`);
    } else if (item.url && !safeWebUrl(item.url)) {
      errors.push(`${itemPath}: url must be a safe HTTP(S) or root-relative URL.`);
    }
  });
}

function validateSiblings(attrs: Record<string, any>, path: string, errors: string[]): void {
  optionalString(attrs, "title", path, 200, errors);
  if (attrs.mode !== undefined && !["auto", "siblings", "children"].includes(attrs.mode)) errors.push(`${path}: invalid relationship mode.`);
}

function validateVideo(attrs: Record<string, any>, path: string, errors: string[]): void {
  optionalString(attrs, "title", path, 300, errors);
  optionalString(attrs, "caption", path, 2000, errors);
  optionalString(attrs, "url", path, 2048, errors);
  if (attrs.url) {
    if (!safeHttpsUrl(attrs.url)) errors.push(`${path}: url must be a valid HTTPS URL.`);
    if (!String(attrs.title || "").trim()) errors.push(`${path}: an accessible video title is required.`);
  }
}

export interface NormalizedLocation {
  name: string;
  address: string;
  locality: string;
  region: string;
  postal_code: string;
  country: string;
  latitude: number | null;
  longitude: number | null;
}

function coordinate(value: unknown): number | null {
  if (value === "" || value == null) return null;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return Number.NaN;
    return Number(text);
  }
  if (typeof value !== "number") return Number.NaN;
  return value;
}

export function normalizeLocation(attrs: Record<string, any>): NormalizedLocation | null {
  const strings = ["name", "address", "locality", "region", "postal_code", "country"];
  if (strings.some((key) => typeof attrs[key] !== "string")) return null;
  const name = String(attrs.name || "").trim();
  const address = String(attrs.address || "").trim();
  if (!name || !address) return null;
  const latitude = coordinate(attrs.latitude);
  const longitude = coordinate(attrs.longitude);
  if ((latitude == null) !== (longitude == null)) return null;
  if (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) return null;
  if (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) return null;
  return {
    name, address,
    locality: String(attrs.locality || "").trim(),
    region: String(attrs.region || "").trim(),
    postal_code: String(attrs.postal_code || "").trim(),
    country: String(attrs.country || "").trim(),
    latitude: latitude == null ? null : latitude,
    longitude: longitude == null ? null : longitude,
  };
}

export function locationMapUrl(location: NormalizedLocation): string {
  if (location.latitude != null && location.longitude != null) {
    return `https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=16/${location.latitude}/${location.longitude}`;
  }
  const query = [location.name, location.address, location.locality, location.region, location.postal_code, location.country].filter(Boolean).join(", ");
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}`;
}

function validateLocation(attrs: Record<string, any>, path: string, errors: string[]): void {
  const strings = ["name", "address", "locality", "region", "postal_code", "country"];
  const limits = [200, 500, 200, 200, 50, 100];
  strings.forEach((key, index) => optionalString(attrs, key, path, limits[index], errors));
  for (const key of ["latitude", "longitude"]) {
    if (attrs[key] !== undefined && typeof attrs[key] !== "string" && typeof attrs[key] !== "number") errors.push(`${path}: ${key} must be a coordinate.`);
  }
  const hasCoordinate = (value: unknown) => value != null && value !== "";
  const populated = strings.some((key) => typeof attrs[key] === "string" && attrs[key].trim()) || hasCoordinate(attrs.latitude) || hasCoordinate(attrs.longitude);
  if (populated && !normalizeLocation(attrs)) errors.push(`${path}: provide a name, address, and either both valid coordinates or neither.`);
}

export function validateStructuredBlockAttrs(type: unknown, attrs: unknown): string[] {
  if (!isStructuredBlockType(type)) return [];
  if (!isRecord(attrs)) return ["Block attrs must be an object."];
  const errors: string[] = [];
  switch (type) {
    case "faq": validateFaq(attrs, "FAQ", errors); break;
    case "howto": validateHowTo(attrs, "How-to", errors); break;
    case "related": validateRelated(attrs, "Related content", errors); break;
    case "siblings": validateSiblings(attrs, "Siblings & subpages", errors); break;
    case "reading_time": break;
    case "video": validateVideo(attrs, "Video", errors); break;
    case "location": validateLocation(attrs, "Location", errors); break;
  }
  return errors;
}

export function validateStructuredBlock(block: unknown): string[] {
  if (!isRecord(block)) return ["Block must be an object."];
  return validateStructuredBlockAttrs(block.type, block.attrs);
}

export function validateStructuredBlocks(blocks: unknown): string[] {
  if (!Array.isArray(blocks)) return ["Content blocks must be an array."];
  return blocks.flatMap((block, index) => validateStructuredBlock(block).map((error) => `Block ${index + 1}: ${error}`));
}

/** Text used by automatic reading-time estimates and excerpts; entity titles are deliberately excluded. */
export function structuredBlockPlainText(block: Block): string {
  const attrs = isRecord(block.attrs) ? block.attrs : {};
  const strings = (values: unknown, keys: string[]): string[] => Array.isArray(values)
    ? values.filter(isRecord).flatMap((item) => keys.map((key) => typeof item[key] === "string" ? item[key] : "")).filter(Boolean)
    : [];
  switch (block.type) {
    case "faq": return [attrs.title, ...strings(attrs.items, ["question", "answer"])].filter((value) => typeof value === "string").join(" ");
    case "howto": return [attrs.title, attrs.description, ...strings(attrs.steps, ["title", "text"])].filter((value) => typeof value === "string").join(" ");
    case "related": return [attrs.title, ...(Array.isArray(attrs.items) ? attrs.items.filter((item) => isRecord(item)
      && (item.kind || (item.entity_id != null ? "entity" : "link")) === "link"
      && typeof item.title === "string").map((item) => item.title) : [])].filter((value) => typeof value === "string").join(" ");
    case "siblings": return typeof attrs.title === "string" ? attrs.title : "";
    case "video": return [attrs.title, attrs.caption].filter((value) => typeof value === "string").join(" ");
    case "location": return ["name", "address", "locality", "region", "postal_code", "country"].map((key) => typeof attrs[key] === "string" ? attrs[key] : "").join(" ");
    default: return "";
  }
}

/** Remove cached entity labels from headless/public payloads; resolved links carry public titles. */
export function redactRelatedEntityRows(blocks: Block[]): Block[] {
  return blocks.map((block) => {
    if (block.type !== "related" || !isRecord(block.attrs) || !Array.isArray(block.attrs.items)) return block;
    return {
      ...block,
      attrs: {
        ...block.attrs,
        items: block.attrs.items.map((item: unknown) => {
          if (!isRecord(item)) return item;
          const kind = item.kind || (item.entity_id != null ? "entity" : "link");
          if (kind !== "entity") return item;
          return { kind: "entity", entity_type: item.entity_type, entity_id: item.entity_id };
        }),
      },
    };
  });
}
