import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { resolveOrigin, absoluteUrl } from "@/lib/seo";
import { ensureDefaultLanguage, getDefaultLanguage, getLanguages, localizedPath } from "@/lib/languages";
import { compilePostViewAccessPredicate } from "@/lib/posts";
import { SQL_NOT_PASSWORD_PROTECTED_POST } from "@/lib/post-password";
import { compileProductViewAccessPredicate } from "@/lib/shop/products";
import { getShopSettings } from "@/lib/shop/core";
import { getDiscoverySettings } from "../settings";
import { getProfiles, listRepresentations } from "../store";
import { defaultKindFor, effectiveIndexPolicy } from "../policy";
import type { DiscoveryEntityKind, DiscoveryProfile, DiscoveryRepresentation, DiscoverySettings } from "../types";
import type { Block } from "@/lib/types";

export interface DiscoveryIndexEntry {
  key: string;
  kind: DiscoveryEntityKind | "static";
  id: number;
  title: string;
  description: string;
  url: string;
  path: string;
  locale: string;
  modified?: string;
  published?: string;
  images: Array<{ url: string; title?: string; caption?: string }>;
  alternates: Record<string, string>;
  blocks: Block[];
  taxonomy?: string;
  product?: { name: string; sku: string; price: number | null; currency: string; inStock: boolean };
}

export interface DiscoveryCatalog {
  origin: string;
  entries: DiscoveryIndexEntry[];
  settings: DiscoverySettings;
  siteTitle: string;
  profiles: Map<string, DiscoveryProfile>;
  representations: DiscoveryRepresentation[];
}

export interface DiscoveryNewsEntry {
  title: string;
  description: string;
  published: string;
  image?: string;
}

function parseBlocks(value: unknown): Block[] {
  if (Array.isArray(value)) return value as Block[];
  if (typeof value !== "string") return [];
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

function plain(value: unknown): string {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim().slice(0, 5000);
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function isoDate(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value));
    if (Number.isFinite(timestamp) && timestamp > 0) return new Date(timestamp).toISOString();
  }
  return undefined;
}

function latestDate(...values: unknown[]): string | undefined {
  const timestamps = values.map((value) => value === null || value === undefined || value === "" ? 0 : Date.parse(String(value)))
    .filter((value) => Number.isFinite(value) && value > 0);
  return timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : undefined;
}

function mediaUrl(base: string, value: unknown): string | undefined {
  const clean = text(value);
  if (!clean) return undefined;
  try { return new URL(clean, base).toString(); } catch { return undefined; }
}

function nestedBlocks(blocks: Block[]): Block[] {
  const output: Block[] = [];
  const visit = (items: Block[]) => {
    for (const block of items) {
      output.push(block);
      for (const value of Object.values(block.attrs || {})) {
        if (Array.isArray(value) && value.every((item) => item && typeof item === "object" && "type" in item)) visit(value as Block[]);
      }
    }
  };
  visit(blocks);
  return output;
}

function blockImages(blocks: Block[], origin: string) {
  const images: DiscoveryIndexEntry["images"] = [];
  for (const block of nestedBlocks(blocks)) {
    const candidates = block.type === "gallery" && Array.isArray(block.attrs?.images) ? block.attrs.images : [block.attrs || {}];
    for (const item of candidates) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const url = mediaUrl(origin, item.src || item.url);
      if (!url) continue;
      images.push({ url, title: text(item.alt || item.title) || undefined, caption: text(item.caption) || undefined });
    }
  }
  return images;
}

function blockVideos(blocks: Block[], origin: string) {
  const videos: Array<{ url: string; title: string; description: string; thumbnail?: string }> = [];
  for (const block of nestedBlocks(blocks)) {
    if (block.type !== "video" && block.type !== "embed") continue;
    const url = text(block.attrs?.src || block.attrs?.url);
    if (!/^https?:\/\//i.test(url)) continue;
    videos.push({
      url,
      title: text(block.attrs?.title || block.attrs?.caption) || "Video",
      description: text(block.attrs?.description || block.attrs?.caption),
      thumbnail: mediaUrl(origin, block.attrs?.poster || block.attrs?.thumbnail),
    });
  }
  return videos;
}

export function discoveryEntryVideos(entry: DiscoveryIndexEntry, representations: Awaited<ReturnType<typeof listRepresentations>>) {
  const fromBlocks = blockVideos(entry.blocks, entry.url);
  const configured = representations.filter((item) => item.enabled && item.kind === "video" && item.entity_kind === entry.kind && item.entity_id === entry.id).map((item) => ({
    url: text(item.data.url || item.data.content_url),
    title: text(item.data.title) || entry.title,
    description: text(item.data.description) || entry.description,
    thumbnail: mediaUrl(entry.url, item.data.thumbnail),
  })).filter((item) => /^https?:\/\//i.test(item.url));
  return [...configured, ...fromBlocks];
}

export function discoveryEntryNews(entry: DiscoveryIndexEntry, representations: Awaited<ReturnType<typeof listRepresentations>>): DiscoveryNewsEntry[] {
  if (entry.kind !== "post") return [];
  const configured = representations.filter((item) => item.enabled && item.kind === "news" && item.entity_kind === entry.kind && item.entity_id === entry.id);
  const output: DiscoveryNewsEntry[] = configured.map((item) => {
    const published = isoDate(item.data.publication_date, item.data.published_at, item.data.datePublished, entry.published, entry.modified);
    return {
      title: text(item.data.headline || item.data.title) || entry.title,
      description: text(item.data.description) || entry.description,
      published: published || "",
      image: mediaUrl(entry.url, item.data.image || item.data.image_url),
    };
  }).filter((item) => Boolean(item.published));
  if (output.length) return output;
  const published = isoDate(entry.published, entry.modified);
  return published ? [{ title: entry.title, description: entry.description, published }] : [];
}

export async function getDiscoveryCatalog(): Promise<DiscoveryCatalog> {
  const [site, discovery, origin] = await Promise.all([getSettings(), getDiscoverySettings(), resolveOrigin()]);
  await ensureDefaultLanguage();
  if (!origin || site.blog_public === false) return { origin, entries: [], settings: discovery, siteTitle: site.site_title || "Rayomand CMS", profiles: new Map(), representations: [] };
  const def = await getDefaultLanguage();
  const defaultLang = def?.slug || "en";
  const hideDefault = site.hide_default !== false;
  const languages = await getLanguages(false);
  const link = (path: string, lang = defaultLang) => absoluteUrl(origin, localizedPath(path, lang, defaultLang, hideDefault));
  const staticAlternates = (path: string) => {
    const alternates = Object.fromEntries(languages.map((language) => [language.slug, link(path, language.slug)]));
    if (languages.length) alternates["x-default"] = link(path, defaultLang);
    return alternates;
  };
  const entries: DiscoveryIndexEntry[] = [];
  const db = getDb();
  const contentTypes = await db.many("SELECT id,access,entity_type,base_type FROM model_content_types");
  const postParams: unknown[] = [];
  const postAccess = compilePostViewAccessPredicate(contentTypes, null, postParams);
  const postRows = await db.many(
    `SELECT p.id,p.type,p.title,p.slug,p.lang,p.translation_id,p.excerpt,p.content,p.created_at,p.updated_at,p.published_at,m.stored_name AS image,m.alt AS image_alt
     FROM posts p LEFT JOIN media m ON m.id=p.featured_media_id
     WHERE p.status='publish' AND ${postAccess} AND ${SQL_NOT_PASSWORD_PROTECTED_POST} ORDER BY p.translation_id,p.lang,p.id`, ...postParams,
  ) as any[];
  const productParams: unknown[] = [];
  const productAccess = compileProductViewAccessPredicate(contentTypes, null, productParams);
  const productRows = await db.many(
    `SELECT p.id,p.name,p.slug,p.short_description,p.description,p.images,p.updated_at,p.created_at,p.sku,p.price,p.stock_status
     FROM products p WHERE p.status='publish' AND p.catalog_visibility!='hidden' AND p.type!='variation' AND (${productAccess}) ORDER BY p.id`, ...productParams,
  ) as any[];
  // Only category/tag have native public archives. Product taxonomy remains a
  // collection filter and must not be emitted as a nonexistent topic/label URL.
  const termRows = await db.many(
    "SELECT id,name,slug,description,lang,taxonomy,translation_id FROM terms WHERE taxonomy IN ('category','tag') ORDER BY id",
  ) as any[];
  const publicPostIds = postRows.filter((row) => row.type === "post").map((row) => Number(row.id));
  const termStatsRows = publicPostIds.length ? await db.many(
    `SELECT r.term_id,COUNT(*)::int AS item_count,MAX(p.updated_at) AS modified
     FROM term_relationships r JOIN posts p ON p.id=r.post_id
     WHERE p.id=ANY($1::int[]) AND p.type='post' GROUP BY r.term_id`,
    publicPostIds,
  ) as any[] : [];
  const termStats = new Map(termStatsRows.map((row) => [Number(row.term_id), row]));
  const authorRows = await db.many(
    `SELECT u.id,u.username,u.display_name,u.bio,u.created_at,MAX(p.updated_at) AS modified
     FROM users u JOIN posts p ON p.author_id=u.id
     WHERE p.status='publish' AND p.type='post' AND ${postAccess} AND ${SQL_NOT_PASSWORD_PROTECTED_POST}
     GROUP BY u.id,u.username,u.display_name,u.bio,u.created_at ORDER BY u.id`, ...postParams,
  ) as any[];
  const entities = [
    ...postRows.map((row) => ({ entity_kind: row.type as DiscoveryEntityKind, entity_id: Number(row.id) })),
    ...productRows.map((row) => ({ entity_kind: "product" as const, entity_id: Number(row.id) })),
    ...termRows.map((row) => ({ entity_kind: "term" as const, entity_id: Number(row.id) })),
    ...authorRows.map((row) => ({ entity_kind: "user" as const, entity_id: Number(row.id) })),
  ];
  const profiles = await getProfiles(entities);
  const representations = await listRepresentations();
  const shop = await getShopSettings();
  // An owner who does not run a shop keeps it out of the sitemap entirely.
  const shopInSitemap = discovery.shop_in_sitemap !== false;
  const allowed = (kind: DiscoveryEntityKind, id: number, taxonomy = "") => {
    const profile = profiles.get(`${kind}:${id}`) || null;
    return effectiveIndexPolicy(profile, defaultKindFor(kind, taxonomy), discovery).index;
  };
  const postGroups = new Map<number, any[]>();
  for (const row of postRows) {
    const group = Number(row.translation_id) || Number(row.id);
    if (!postGroups.has(group)) postGroups.set(group, []);
    postGroups.get(group)!.push(row);
  }
  for (const group of postGroups.values()) {
    const alternates: Record<string, string> = {};
    for (const row of group) alternates[row.lang || defaultLang] = link(`/read/${row.slug}`, row.lang || defaultLang);
    if (group.some((row) => (row.lang || defaultLang) === defaultLang)) alternates["x-default"] = link(`/read/${group.find((row) => (row.lang || defaultLang) === defaultLang).slug}`, defaultLang);
    for (const row of group) {
      const kind = row.type as DiscoveryEntityKind;
      const profile = profiles.get(`${kind}:${row.id}`);
      const path = link(`/read/${row.slug}`, row.lang || defaultLang);
      const canonical = profile?.canonical_url?.trim() ? absoluteUrl(origin, profile.canonical_url.trim()) : path;
      if (!allowed(kind, row.id) || canonical.replace(/\/+$/, "") !== path) continue;
      const blocks = parseBlocks(row.content);
      const featured = mediaUrl(origin, row.image ? `/uploads/${row.image}` : "");
      const images = [...(featured ? [{ url: featured, title: row.image_alt || row.title }] : []), ...blockImages(blocks, origin)];
      entries.push({ key: `${kind}:${row.id}`, kind, id: Number(row.id), title: profile?.seo_title || row.title, description: profile?.meta_description || plain(row.excerpt), url: canonical, path, locale: row.lang || defaultLang, modified: latestDate(row.updated_at, row.published_at, row.created_at, profile?.updated_at), published: isoDate(row.published_at, row.created_at), images, alternates, blocks });
    }
  }
  for (const row of shopInSitemap ? productRows : []) {
    const profile = profiles.get(`product:${row.id}`);
    const path = link(`/collection/items/${row.slug}`);
    const canonical = profile?.canonical_url?.trim() ? absoluteUrl(origin, profile.canonical_url.trim()) : path;
    if (!allowed("product", row.id) || canonical.replace(/\/+$/, "") !== path) continue;
    let images: any[] = [];
    try { images = Array.isArray(row.images) ? row.images : JSON.parse(row.images || "[]"); } catch { images = []; }
    const productImages = images.flatMap((image) => {
      if (!image || typeof image !== "object" || Array.isArray(image)) return [];
      const url = mediaUrl(origin, image.src || image.url);
      return url ? [{ url, title: text(image.alt) || row.name }] : [];
    });
    entries.push({
      key: `product:${row.id}`, kind: "product", id: Number(row.id), title: profile?.seo_title || row.name,
      description: profile?.meta_description || plain(row.short_description || row.description), url: canonical,
      path, locale: defaultLang, modified: latestDate(row.updated_at, row.created_at, profile?.updated_at), published: isoDate(row.created_at),
      images: productImages,
      alternates: { [defaultLang]: path, "x-default": path }, blocks: [],
      product: { name: row.name, sku: row.sku, price: row.price == null ? null : Number(row.price), currency: String(shop.currency || "USD"), inStock: row.stock_status !== "outofstock" },
    });
  }
  const termGroups = new Map<number, any[]>();
  for (const row of termRows) {
    const group = Number(row.translation_id) || Number(row.id);
    if (!termGroups.has(group)) termGroups.set(group, []);
    termGroups.get(group)!.push(row);
  }
  for (const group of termGroups.values()) {
    const alternates: Record<string, string> = {};
    for (const row of group) {
      const lang = row.lang || defaultLang;
      alternates[lang] = link(row.taxonomy === "tag" ? `/labels/${row.slug}` : `/topics/${row.slug}`, lang);
    }
    const defaultTerm = group.find((row) => (row.lang || defaultLang) === defaultLang);
    if (defaultTerm) alternates["x-default"] = link(defaultTerm.taxonomy === "tag" ? `/labels/${defaultTerm.slug}` : `/topics/${defaultTerm.slug}`, defaultLang);
    for (const row of group) {
      const stats = termStats.get(Number(row.id));
      if (!stats || Number(stats.item_count) <= 0) continue;
      const profile = profiles.get(`term:${row.id}`);
      const lang = row.lang || defaultLang;
      const path = link(row.taxonomy === "tag" ? `/labels/${row.slug}` : `/topics/${row.slug}`, lang);
      const canonical = profile?.canonical_url?.trim() ? absoluteUrl(origin, profile.canonical_url.trim()) : path;
      if (!allowed("term", row.id, row.taxonomy) || canonical.replace(/\/+$/, "") !== path) continue;
      entries.push({ key: `term:${row.id}`, kind: "term", id: Number(row.id), title: profile?.seo_title || row.name, description: profile?.meta_description || plain(row.description), url: canonical, path, locale: lang, modified: latestDate(stats.modified, profile?.updated_at), images: [], alternates, blocks: [], taxonomy: row.taxonomy });
    }
  }
  for (const row of authorRows) {
    const profile = profiles.get(`user:${row.id}`);
    const path = link(`/creators/${row.username}`);
    const canonical = profile?.canonical_url?.trim() ? absoluteUrl(origin, profile.canonical_url.trim()) : path;
    if (!allowed("user", row.id) || canonical.replace(/\/+$/, "") !== path) continue;
    entries.push({ key: `user:${row.id}`, kind: "user", id: Number(row.id), title: profile?.seo_title || row.display_name || row.username, description: profile?.meta_description || plain(row.bio), url: canonical, path, locale: defaultLang, modified: latestDate(row.modified, row.created_at, profile?.updated_at), images: [], alternates: { [defaultLang]: path }, blocks: [] });
  }
  const staticModified = entries.reduce<string | undefined>((latest, entry) => latestDate(latest, entry.modified), undefined);
  const defaultImage = mediaUrl(origin, site.default_og_image);
  entries.unshift(
    { key: "static:/", kind: "static", id: 0, title: site.site_title || "Rayomand CMS", description: site.tagline || "", url: link("/"), path: "/", locale: defaultLang, modified: staticModified, images: defaultImage ? [{ url: defaultImage }] : [], alternates: staticAlternates("/"), blocks: [] },
    ...(shopInSitemap ? ([{ key: "static:/collection", kind: "static", id: 0, title: "Collection", description: "", url: link("/collection"), path: "/collection", locale: defaultLang, modified: staticModified, images: [], alternates: staticAlternates("/collection"), blocks: [] }] as DiscoveryIndexEntry[]) : []),
  );
  return { origin, entries, settings: discovery, siteTitle: site.site_title || "Rayomand CMS", profiles, representations };
}

export function discoveryXml(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
