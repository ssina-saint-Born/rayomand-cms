import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { localizedPath } from "@/lib/languages";
import type { Block } from "@/lib/types";
import { analyzeDiscoveryContent } from "./analysis/analyzer";
import { getDiscoverySettings } from "./settings";
import { countUsedKeyphrases, getProfile, listKeyphrases } from "./store";
import type { DiscoveryAnalyzeInput, DiscoveryEntityKind } from "./types";
import { discoveryContentFromBlocks } from "./content";

export interface DiscoveryEntity {
  kind: DiscoveryEntityKind;
  id: number;
  title: string;
  content: string;
  slug: string;
  path: string;
  language: string;
  status: string;
  author_id: number;
  updated_at: string;
  featured_image: string;
  taxonomy?: string;
  product_sku?: string;
  product_identifier?: string;
}

export function absoluteDiscoveryUrl(path: string, origin: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (!origin) return path;
  return new URL(path.startsWith("/") ? path : `/${path}`, origin.replace(/\/$/, "")).toString();
}

export function discoveryEntityPath(kind: DiscoveryEntityKind, slug: string, taxonomy = ""): string {
  if (kind === "post" || kind === "page") return `/read/${slug}`;
  if (kind === "product") return `/collection/items/${slug}`;
  if (kind === "term") return taxonomy === "tag" || taxonomy === "product_tag" ? `/labels/${slug}` : `/topics/${slug}`;
  return `/creators/${slug}`;
}

export async function getDiscoveryEntity(kind: DiscoveryEntityKind, id: number): Promise<DiscoveryEntity | null> {
  const settings = await getSettings();
  let row: any;
  if (kind === "post" || kind === "page") {
    row = await getDb().one("SELECT * FROM posts WHERE id=$1 AND type=$2", id, kind);
    if (!row) return null;
    const language = row.lang || settings.default_language;
    const path = localizedPath(discoveryEntityPath(kind, row.slug), language, settings.default_language, settings.hide_default);
    const featured = row.featured_media_id
      ? await getDb().one("SELECT url FROM media WHERE id=$1", row.featured_media_id)
      : null;
    return {
      kind, id: Number(row.id), title: row.title, content: discoveryContentFromBlocks(row.content), slug: row.slug,
      path, language, status: row.status, author_id: Number(row.author_id), updated_at: row.updated_at,
      featured_image: featured?.url || "",
    };
  }
  if (kind === "product") {
    row = await getDb().one("SELECT * FROM products WHERE id=$1", id);
    if (!row) return null;
    const language = settings.default_language;
    return {
      kind, id: Number(row.id), title: row.name, content: [row.short_description, row.description].filter(Boolean).join("\n\n"),
      slug: row.slug, path: localizedPath(discoveryEntityPath(kind, row.slug), language, settings.default_language, settings.hide_default),
      language, status: row.status, author_id: 0, updated_at: row.updated_at,
      featured_image: Array.isArray(row.images) ? row.images[0]?.src || "" : "",
      product_sku: row.sku || "",
      product_identifier: row.sku || "",
    };
  }
  if (kind === "term") {
    row = await getDb().one("SELECT * FROM terms WHERE id=$1", id);
    if (!row) return null;
    const language = row.lang || settings.default_language;
    return {
      kind, id: Number(row.id), title: row.name, content: row.description || "", slug: row.slug,
      path: localizedPath(discoveryEntityPath(kind, row.slug, row.taxonomy), language, settings.default_language, settings.hide_default),
      language, status: "publish", author_id: 0, updated_at: nowText(row.updated_at),
      featured_image: "", taxonomy: row.taxonomy,
    };
  }
  row = await getDb().one("SELECT * FROM users WHERE id=$1", id);
  if (!row) return null;
  return {
    kind, id: Number(row.id), title: row.display_name, content: row.bio || "", slug: row.username,
    path: localizedPath(discoveryEntityPath(kind, row.username), settings.default_language, settings.default_language, settings.hide_default),
    language: settings.default_language, status: "publish", author_id: Number(row.id), updated_at: row.created_at,
    featured_image: "",
  };
}

function nowText(value: unknown): string {
  return typeof value === "string" ? value : new Date().toISOString();
}

export async function analyzeDiscoveryEntity(kind: DiscoveryEntityKind, id: number): Promise<{ entity: DiscoveryEntity; result: ReturnType<typeof analyzeDiscoveryContent> }> {
  const entity = await getDiscoveryEntity(kind, id);
  if (!entity) throw new Error("Entity not found.");
  const profile = await getProfile(kind, id);
  const keyphrases = await listKeyphrases(kind, id);
  const discovery = await getDiscoverySettings();
  const site = await getSettings();
  const used = await countUsedKeyphrases(keyphrases.map((item) => item.phrase), { entity_kind: kind, entity_id: id });
  const input: DiscoveryAnalyzeInput = {
    title: entity.title,
    seo_title: profile?.seo_title || entity.title,
    meta_description: profile?.meta_description || "",
    content: entity.content,
    slug: entity.slug,
    url: entity.path,
    permalink: absoluteDiscoveryUrl(profile?.canonical_url || entity.path, site.site_url),
    language: entity.language,
    locale: entity.language,
    keyphrase: keyphrases.find((item) => item.position === 1)?.phrase || "",
    related_keyphrases: keyphrases.filter((item) => item.position > 1).map((item) => item.phrase),
    synonyms: keyphrases.find((item) => item.position === 1)?.synonyms || [],
    used_keyphrase_counts: used.counts,
    used_keyphrase_details: used.details,
    social_title: profile?.social_title,
    social_description: profile?.social_description,
    social_image: profile?.social_image,
    twitter_title: profile?.twitter_title,
    twitter_description: profile?.twitter_description,
    twitter_image: profile?.twitter_image,
    cornerstone: profile?.cornerstone,
    image_count: entity.featured_image ? 1 : 0,
    noindex: profile?.robots_index === "noindex",
    entity_type: kind === "user" ? "post" : kind,
    product_sku: entity.product_sku,
    product_identifier: entity.product_identifier,
  };
  if (!input.meta_description) {
    const plain = entity.content.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    input.meta_description = plain.slice(0, discovery.analysis.meta_description_target);
  }
  return { entity, result: analyzeDiscoveryContent(input) };
}
