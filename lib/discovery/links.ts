import { getDb, now, withTransaction } from "@/lib/db";
import { localizedPath } from "@/lib/languages";
import { getSettings } from "@/lib/options";
import { compilePostViewAccessPredicate } from "@/lib/posts";
import { compileProductViewAccessPredicate } from "@/lib/shop/products";
import { discoveryEntityPath, getDiscoveryEntity, type DiscoveryEntity } from "./entities";
import { discoveryContentFromBlocks } from "./content";
import {
  DEFAULT_SUGGESTION_LIMIT,
  MAX_DISCOVERY_TEXT_CHARACTERS,
  MAX_SUGGESTION_LIMIT,
  assertDiscoveryTextSize,
  buildTfIdfModel,
  cornerstoneFirst,
  cosineSimilarity,
  decodeDiscoveryEntities,
  discoveryPlainText,
  extractProminentTerms,
  isOrphan,
  isOrphanCandidate,
  isStaleCornerstone,
  rankDiscoveryCandidates,
  vectorizeTerms,
  type DiscoveryProminentTerm,
  type DiscoveryTfIdfModel,
} from "./links/scoring";
import { getProfile, getProfiles, listKeyphrases } from "./store";
import type { DiscoveryEntityKind, DiscoveryKeyphrase, DiscoveryProfile } from "./types";

const LINK_KINDS = ["post", "page", "product", "term"] as const;
const KIND_ORDER: Record<DiscoveryEntityKind, number> = { post: 0, page: 1, product: 2, term: 3, user: 4 };
const MAX_GRAPH_ENTITIES = 5000;
const MAX_TOTAL_LINKS = 100000;
const MAX_LINKS_PER_SOURCE = 500;
const MAX_ANCHOR_LENGTH = 500;
const MAX_PAGE_SIZE = 100;
const MAX_STORED_SUGGESTIONS = 1000;
const MAX_BLOCK_JSON_CHARACTERS = MAX_DISCOVERY_TEXT_CHARACTERS * 2;
const REBUILD_LOCK_ID = 7845232;

type PersistedEntityKind = typeof LINK_KINDS[number];
type SuggestionStatus = "open" | "dismissed" | "inserted";

export interface DiscoveryEntityRef {
  kind: DiscoveryEntityKind;
  id: number;
}

export interface DiscoveryGraphEntity extends DiscoveryEntity {
  cornerstone: boolean;
  stale_after_days: number;
  indexable: boolean;
  terms: DiscoveryProminentTerm[];
}

export interface DiscoveryLinkEdge {
  id: number;
  source_kind: PersistedEntityKind;
  source_id: number;
  target_kind: PersistedEntityKind;
  target_id: number;
  anchor: string;
  position: number;
  created_at: string;
}

interface GraphSnapshot {
  entities: DiscoveryGraphEntity[];
  byKey: Map<string, DiscoveryGraphEntity>;
  byPath: Map<string, DiscoveryGraphEntity[]>;
  model: DiscoveryTfIdfModel;
  origin: string;
}

export interface DiscoveryPagination {
  page: number;
  per_page: number;
  total: number;
  pages: number;
}

export interface DiscoveryEntitySummary {
  kind: DiscoveryEntityKind;
  id: number;
  label: string;
  path: string;
  language: string;
  cornerstone: boolean;
  incoming_count: number;
  outgoing_count: number;
  updated_at: string;
}

export interface DiscoverySuggestionItem {
  id?: number;
  source: DiscoveryEntitySummary;
  target: DiscoveryEntitySummary;
  score: number;
  reason: string;
  anchor: string;
  status: SuggestionStatus;
  persisted: boolean;
}

export class DiscoveryLinkLockError extends Error {
  constructor() {
    super("A Discovery link operation is already running.");
    this.name = "DiscoveryLinkLockError";
  }
}

export function entityKey(kind: DiscoveryEntityKind, id: number): string {
  return `${kind}:${id}`;
}

export function validateEntityRef(kind: DiscoveryEntityKind, id: number): DiscoveryEntityRef {
  if (!LINK_KINDS.includes(kind as PersistedEntityKind) && kind !== "user") throw new Error("Invalid entity kind.");
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid entity ID.");
  return { kind, id };
}

function pageValues(page: number, perPage: number): { page: number; per_page: number } {
  const normalizedPage = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1;
  const normalizedPerPage = Number.isFinite(perPage) ? Math.max(1, Math.min(MAX_PAGE_SIZE, Math.trunc(perPage))) : 20;
  return { page: normalizedPage, per_page: normalizedPerPage };
}

function paginate<T>(items: T[], page: number, perPage: number): { items: T[]; pagination: DiscoveryPagination } {
  const pager = pageValues(page, perPage);
  const pages = Math.max(1, Math.ceil(items.length / pager.per_page));
  return {
    items: items.slice((pager.page - 1) * pager.per_page, pager.page * pager.per_page),
    pagination: { ...pager, total: items.length, pages },
  };
}

function jsonValue(value: unknown, fallback: unknown): any {
  if (typeof value !== "string") return value ?? fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

async function keyphrasesFor(entities: DiscoveryEntity[]): Promise<Map<string, DiscoveryKeyphrase[]>> {
  const result = new Map<string, DiscoveryKeyphrase[]>();
  for (let offset = 0; offset < entities.length; offset += 250) {
    const batch = entities.slice(offset, offset + 250);
    const params: unknown[] = [];
    const tuples = batch.map((entity) => {
      params.push(entity.kind, entity.id);
      return `($${params.length - 1},$${params.length})`;
    });
    const rows = await getDb().many(
      `SELECT * FROM ry_discovery_keyphrases WHERE (entity_kind,entity_id) IN (${tuples.join(",")}) ORDER BY position ASC`,
      params,
    );
    for (const row of rows) {
      const key = entityKey(row.entity_kind, Number(row.entity_id));
      const items = result.get(key) ?? [];
      items.push({ ...row, entity_id: Number(row.entity_id), synonyms: jsonValue(row.synonyms, []) });
      result.set(key, items);
    }
  }
  return result;
}

async function loadPublicEntities(includeTerms: boolean): Promise<{ entities: DiscoveryGraphEntity[]; origin: string }> {
  const [settings, contentTypes] = await Promise.all([getSettings(), getDb().many("SELECT id,access,entity_type,base_type FROM model_content_types")]);
  const postParams: unknown[] = [];
  const productParams: unknown[] = [];
  const postAccess = compilePostViewAccessPredicate(contentTypes, null, postParams);
  const productAccess = compileProductViewAccessPredicate(contentTypes, null, productParams);
  const activeLanguage = "p.lang='' OR EXISTS (SELECT 1 FROM languages l WHERE l.slug=p.lang AND l.active=1)";
  const publicPost = `p.status='publish' AND p.type IN ('post','page') AND (${activeLanguage})
    AND NOT EXISTS (SELECT 1 FROM postmeta nm WHERE nm.post_id=p.id AND nm.key='seo_noindex' AND nm.value='1')
    AND (${postAccess})`;
  const [posts, products, terms, users] = await Promise.all([
    getDb().many(
      `SELECT p.id,p.type,p.title,LEFT(p.content,${MAX_BLOCK_JSON_CHARACTERS + 1}) AS content,p.excerpt,p.slug,p.lang,p.author_id,p.updated_at,
        char_length(p.content) AS content_length FROM posts p WHERE ${publicPost} ORDER BY p.type,p.id LIMIT ${MAX_GRAPH_ENTITIES + 1}`,
      postParams,
    ),
    getDb().many(
      `SELECT p.id,p.name AS title,LEFT(COALESCE(p.short_description,'')||E'\n\n'||COALESCE(p.description,''),${MAX_DISCOVERY_TEXT_CHARACTERS + 1}) AS content,
        p.slug,p.status,p.updated_at,char_length(COALESCE(p.short_description,'')||E'\n\n'||COALESCE(p.description,'')) AS content_length
       FROM products p WHERE p.status='publish' AND p.catalog_visibility!='hidden' AND p.type!='variation' AND (${productAccess})
       ORDER BY p.id LIMIT ${MAX_GRAPH_ENTITIES + 1}`,
      productParams,
    ),
    getDb().many(
      `SELECT t.id,t.name AS title,LEFT(t.description,${MAX_DISCOVERY_TEXT_CHARACTERS + 1}) AS content,t.slug,t.lang,t.taxonomy,now()::text AS updated_at,
        char_length(t.description) AS content_length FROM terms t
       WHERE t.taxonomy IN ('category','tag','product_cat','product_tag') AND (t.lang='' OR EXISTS (SELECT 1 FROM languages l WHERE l.slug=t.lang AND l.active=1))
       ORDER BY t.id LIMIT ${MAX_GRAPH_ENTITIES + 1}`,
    ),
    getDb().many(
      `SELECT u.id,u.display_name AS title,LEFT(u.bio,${MAX_DISCOVERY_TEXT_CHARACTERS + 1}) AS content,u.username AS slug,u.created_at AS updated_at,
        char_length(u.bio) AS content_length FROM users u
       WHERE EXISTS (SELECT 1 FROM posts p WHERE p.author_id=u.id AND p.type='post' AND ${publicPost})
       ORDER BY u.id LIMIT ${MAX_GRAPH_ENTITIES + 1}`,
      postParams,
    ),
  ]);
  if (posts.length + products.length + terms.length + users.length > MAX_GRAPH_ENTITIES) {
    throw new Error(`The public Discovery graph exceeds ${MAX_GRAPH_ENTITIES} entities.`);
  }
  const base: DiscoveryEntity[] = [];
  for (const row of posts) {
    if (Number(row.content_length) > MAX_BLOCK_JSON_CHARACTERS) throw new Error("Discovery content is too large.");
    const language = row.lang || settings.default_language;
    base.push({
      kind: row.type, id: Number(row.id), title: row.title, content: discoveryContentFromBlocks(row.content), slug: row.slug,
      path: localizedPath(discoveryEntityPath(row.type, row.slug), language, settings.default_language, settings.hide_default),
      language, status: row.status, author_id: Number(row.author_id), updated_at: row.updated_at, featured_image: "",
    });
  }
  for (const row of products) {
    if (Number(row.content_length) > MAX_DISCOVERY_TEXT_CHARACTERS) throw new Error("Discovery content is too large.");
    base.push({
      kind: "product", id: Number(row.id), title: row.title, content: row.content || "", slug: row.slug,
      path: localizedPath(discoveryEntityPath("product", row.slug), settings.default_language, settings.default_language, settings.hide_default),
      language: settings.default_language, status: row.status, author_id: 0, updated_at: row.updated_at, featured_image: "",
    });
  }
  for (const row of terms) {
    if (Number(row.content_length) > MAX_DISCOVERY_TEXT_CHARACTERS) throw new Error("Discovery content is too large.");
    const language = row.lang || settings.default_language;
    base.push({
      kind: "term", id: Number(row.id), title: row.title, content: row.content || "", slug: row.slug,
      path: localizedPath(discoveryEntityPath("term", row.slug, row.taxonomy), language, settings.default_language, settings.hide_default),
      language, status: "publish", author_id: 0, updated_at: row.updated_at, featured_image: "", taxonomy: row.taxonomy,
    });
  }
  for (const row of users) {
    if (Number(row.content_length) > MAX_DISCOVERY_TEXT_CHARACTERS) throw new Error("Discovery content is too large.");
    base.push({
      kind: "user", id: Number(row.id), title: row.title, content: row.content || "", slug: row.slug,
      path: localizedPath(discoveryEntityPath("user", row.slug), settings.default_language, settings.default_language, settings.hide_default),
      language: settings.default_language, status: "publish", author_id: Number(row.id), updated_at: row.updated_at, featured_image: "",
    });
  }
  const profiles = await getProfiles(base.map(({ kind, id }) => ({ entity_kind: kind, entity_id: id })));
  const indexable = base.filter((entity) => profiles.get(entityKey(entity.kind, entity.id))?.robots_index !== "noindex");
  const phrases = includeTerms ? await keyphrasesFor(indexable) : new Map<string, DiscoveryKeyphrase[]>();
  const entities = indexable.map((entity): DiscoveryGraphEntity => {
    const profile = profiles.get(entityKey(entity.kind, entity.id));
    const keyphrases = phrases.get(entityKey(entity.kind, entity.id)) ?? [];
    return {
      ...entity,
      cornerstone: profile?.cornerstone ?? false,
      stale_after_days: profile?.stale_after_days ?? 180,
      indexable: true,
      terms: includeTerms ? extractProminentTerms({
        title: entity.title,
        content: entity.content,
        seo_title: profile?.seo_title,
        meta_description: profile?.meta_description,
        keyphrases: keyphrases.map((item) => item.phrase),
        synonyms: keyphrases.flatMap((item) => item.synonyms ?? []),
        limit: 120,
      }) : [],
    };
  }).sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id - b.id);
  return { entities, origin: settings.site_url };
}

async function createGraphSnapshot(includeTerms: boolean): Promise<GraphSnapshot> {
  const { entities, origin } = await loadPublicEntities(includeTerms);
  const byKey = new Map(entities.map((entity) => [entityKey(entity.kind, entity.id), entity]));
  const byPath = new Map<string, DiscoveryGraphEntity[]>();
  for (const entity of entities) {
    if (!LINK_KINDS.includes(entity.kind as PersistedEntityKind)) continue;
    const path = normalizePathname(entity.path);
    const matches = byPath.get(path) ?? [];
    matches.push(entity);
    byPath.set(path, matches);
  }
  return { entities, byKey, byPath, model: buildTfIdfModel(entities.map((entity) => entity.terms)), origin };
}

function normalizePathname(value: string): string {
  let pathname = value;
  try { pathname = decodeURIComponent(value); } catch { /* Keep malformed escapes literal. */ }
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function internalLinks(content: string): Array<{ href: string; anchor: string }> {
  assertDiscoveryTextSize(content);
  const links: Array<{ href: string; anchor: string }> = [];
  for (const match of content.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const hrefMatch = match[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = decodeDiscoveryEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    if (!href || href.startsWith("#")) continue;
    links.push({ href, anchor: discoveryPlainText(match[2]).replace(/\s+/g, " ").trim().slice(0, MAX_ANCHOR_LENGTH) });
    if (links.length > MAX_LINKS_PER_SOURCE) throw new Error("A source has too many internal links.");
  }
  return links;
}

function targetFor(snapshot: GraphSnapshot, source: DiscoveryGraphEntity, href: string): DiscoveryGraphEntity | null {
  let base: URL;
  let resolved: URL;
  try {
    base = new URL(source.path, "https://discovery.invalid");
    resolved = new URL(href, base);
  } catch { return null; }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
  if (resolved.origin !== base.origin) {
    try {
      if (!snapshot.origin || new URL(snapshot.origin).origin !== resolved.origin) return null;
    } catch { return null; }
  }
  const matches = snapshot.byPath.get(normalizePathname(resolved.pathname)) ?? [];
  return matches.length === 1 ? matches[0] : null;
}

function extractEdges(snapshot: GraphSnapshot): Array<Omit<DiscoveryLinkEdge, "id" | "created_at">> {
  const edges: Array<Omit<DiscoveryLinkEdge, "id" | "created_at">> = [];
  for (const source of snapshot.entities) {
    if (!LINK_KINDS.includes(source.kind as PersistedEntityKind)) continue;
    let position = 0;
    for (const link of internalLinks(source.content)) {
      const target = targetFor(snapshot, source, link.href);
      if (!target || entityKey(target.kind, target.id) === entityKey(source.kind, source.id)) continue;
      position++;
      edges.push({
        source_kind: source.kind as PersistedEntityKind,
        source_id: source.id,
        target_kind: target.kind as PersistedEntityKind,
        target_id: target.id,
        anchor: link.anchor,
        position,
      });
      if (edges.length > MAX_TOTAL_LINKS) throw new Error(`The Discovery graph exceeds ${MAX_TOTAL_LINKS} links.`);
    }
  }
  return edges;
}

async function acquireLock(key: string | number): Promise<void> {
  const sql = typeof key === "number"
    ? "SELECT pg_try_advisory_xact_lock($1::bigint) AS locked"
    : "SELECT pg_try_advisory_xact_lock(hashtext($1)::bigint) AS locked";
  const row = await getDb().one(sql, [key]);
  if (!row?.locked) throw new DiscoveryLinkLockError();
}

async function insertEdges(edges: Array<Omit<DiscoveryLinkEdge, "id" | "created_at">>, timestamp: string): Promise<void> {
  for (let offset = 0; offset < edges.length; offset += 250) {
    const batch = edges.slice(offset, offset + 250);
    const params: unknown[] = [];
    const values = batch.map((edge) => {
      params.push(edge.source_kind, edge.source_id, edge.target_kind, edge.target_id, edge.anchor, edge.position, timestamp);
      const start = params.length - 6;
      return `($${start},$${start + 1},$${start + 2},$${start + 3},$${start + 4},$${start + 5},$${start + 6})`;
    });
    await getDb().execute(
      `INSERT INTO ry_discovery_links (source_kind,source_id,target_kind,target_id,anchor,position,created_at) VALUES ${values.join(",")}`,
      params,
    );
  }
}

async function pruneSuggestions(entities: DiscoveryGraphEntity[]): Promise<void> {
  const keys = entities.filter((entity) => LINK_KINDS.includes(entity.kind as PersistedEntityKind))
    .map((entity) => ({ kind: entity.kind, id: entity.id }));
  const json = JSON.stringify(keys);
  await getDb().execute(
    `DELETE FROM ry_discovery_suggestions s WHERE
      NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($1::jsonb) e(kind text,id integer) WHERE e.kind=s.source_kind AND e.id=s.source_id)
      OR NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($1::jsonb) e(kind text,id integer) WHERE e.kind=s.target_kind AND e.id=s.target_id)`,
    [json],
  );
}

export async function rebuildDiscoveryLinks(): Promise<{ rebuilt_at: string; entities: number; links: number; linkable_entities: number }> {
  return withTransaction(async () => {
    await acquireLock(REBUILD_LOCK_ID);
    const snapshot = await createGraphSnapshot(false);
    const edges = extractEdges(snapshot);
    const timestamp = now();
    await getDb().execute("DELETE FROM ry_discovery_links");
    await insertEdges(edges, timestamp);
    await pruneSuggestions(snapshot.entities);
    return {
      rebuilt_at: timestamp,
      entities: snapshot.entities.length,
      links: edges.length,
      linkable_entities: snapshot.entities.filter((entity) => LINK_KINDS.includes(entity.kind as PersistedEntityKind)).length,
    };
  });
}

async function persistedLinks(snapshot: GraphSnapshot): Promise<DiscoveryLinkEdge[]> {
  const rows = await getDb().many(
    `SELECT * FROM ry_discovery_links ORDER BY id ASC LIMIT ${MAX_TOTAL_LINKS + 1}`,
  );
  if (rows.length > MAX_TOTAL_LINKS) throw new Error(`The Discovery graph exceeds ${MAX_TOTAL_LINKS} links.`);
  return rows.map((row) => ({
    id: Number(row.id),
    source_kind: row.source_kind,
    source_id: Number(row.source_id),
    target_kind: row.target_kind,
    target_id: Number(row.target_id),
    anchor: row.anchor,
    position: Number(row.position),
    created_at: row.created_at,
  })).filter((edge) => snapshot.byKey.has(entityKey(edge.source_kind, edge.source_id))
    && snapshot.byKey.has(entityKey(edge.target_kind, edge.target_id)));
}

function linkCounts(snapshot: GraphSnapshot, edges: DiscoveryLinkEdge[]): Map<string, { incoming: number; outgoing: number }> {
  const counts = new Map(snapshot.entities.map((entity) => [entityKey(entity.kind, entity.id), { incoming: 0, outgoing: 0 }]));
  for (const edge of edges) {
    const source = counts.get(entityKey(edge.source_kind, edge.source_id));
    const target = counts.get(entityKey(edge.target_kind, edge.target_id));
    if (source) source.outgoing++;
    if (target) target.incoming++;
  }
  return counts;
}

function summary(
  entity: DiscoveryEntity,
  profile: Pick<DiscoveryProfile, "cornerstone"> | null | undefined,
  counts: Map<string, { incoming: number; outgoing: number }>,
): DiscoveryEntitySummary {
  const count = counts.get(entityKey(entity.kind, entity.id)) ?? { incoming: 0, outgoing: 0 };
  return {
    kind: entity.kind,
    id: entity.id,
    label: entity.title,
    path: entity.path,
    language: entity.language,
    cornerstone: profile?.cornerstone ?? false,
    incoming_count: count.incoming,
    outgoing_count: count.outgoing,
    updated_at: entity.updated_at,
  };
}

export async function listDiscoveryLinks(query: {
  entity?: DiscoveryEntityRef;
  direction?: "incoming" | "outgoing" | "all";
  page?: number;
  per_page?: number;
}): Promise<{ items: Array<{ id: number; source: DiscoveryEntitySummary; target: DiscoveryEntitySummary; anchor: string; position: number; created_at: string }>; pagination: DiscoveryPagination; summary: DiscoveryEntitySummary | null }> {
  const snapshot = await createGraphSnapshot(false);
  const edges = await persistedLinks(snapshot);
  const counts = linkCounts(snapshot, edges);
  const key = query.entity ? entityKey(query.entity.kind, query.entity.id) : "";
  const direction = query.direction ?? "all";
  const filtered = edges.filter((edge) => {
    if (!key || direction === "all") return true;
    return direction === "incoming"
      ? entityKey(edge.target_kind, edge.target_id) === key
      : entityKey(edge.source_kind, edge.source_id) === key;
  });
  const items = filtered.map((edge) => ({
    id: edge.id,
    source: summary(snapshot.byKey.get(entityKey(edge.source_kind, edge.source_id))!, snapshot.byKey.get(entityKey(edge.source_kind, edge.source_id)), counts),
    target: summary(snapshot.byKey.get(entityKey(edge.target_kind, edge.target_id))!, snapshot.byKey.get(entityKey(edge.target_kind, edge.target_id)), counts),
    anchor: edge.anchor,
    position: edge.position,
    created_at: edge.created_at,
  }));
  const entity = query.entity ? snapshot.byKey.get(key) : null;
  return {
    ...paginate(items, query.page ?? 1, query.per_page ?? 20),
    summary: entity ? summary(entity, entity, counts) : null,
  };
}

async function suggestionStatuses(source: DiscoveryEntityRef): Promise<Map<string, SuggestionStatus>> {
  const result = new Map<string, SuggestionStatus>();
  if (!LINK_KINDS.includes(source.kind as PersistedEntityKind)) return result;
  const rows = await getDb().many(
    "SELECT target_kind,target_id,status FROM ry_discovery_suggestions WHERE source_kind=$1 AND source_id=$2 LIMIT $3",
    [source.kind, source.id, MAX_STORED_SUGGESTIONS + 1],
  );
  if (rows.length > MAX_STORED_SUGGESTIONS) throw new Error("Too many stored Discovery suggestions.");
  for (const row of rows) result.set(entityKey(row.target_kind, Number(row.target_id)), row.status);
  return result;
}

async function saveSuggestions(source: DiscoveryEntityRef, items: DiscoverySuggestionItem[], timestamp: string): Promise<void> {
  if (!items.length) {
    await getDb().execute("DELETE FROM ry_discovery_suggestions WHERE source_kind=$1 AND source_id=$2 AND status='open'", [source.kind, source.id]);
    return;
  }
  const params: unknown[] = [];
  const values = items.map((item) => {
    params.push(source.kind, source.id, item.target.kind, item.target.id, item.score, item.reason, item.anchor, timestamp, timestamp);
    const start = params.length - 8;
    return `($${start},$${start + 1},$${start + 2},$${start + 3},$${start + 4},$${start + 5},$${start + 6},$${start + 7},$${start + 8})`;
  });
  const rows = await getDb().many(
    `INSERT INTO ry_discovery_suggestions (source_kind,source_id,target_kind,target_id,score,reason,anchor,created_at,updated_at)
     VALUES ${values.join(",")} ON CONFLICT (source_kind,source_id,target_kind,target_id)
     DO UPDATE SET score=EXCLUDED.score,reason=EXCLUDED.reason,anchor=EXCLUDED.anchor,updated_at=EXCLUDED.updated_at RETURNING id,target_kind,target_id`,
    params,
  );
  const ids = new Map(rows.map((row) => [entityKey(row.target_kind, Number(row.target_id)), Number(row.id)]));
  for (const item of items) item.id = ids.get(entityKey(item.target.kind, item.target.id));
  const deleteParams: unknown[] = [source.kind, source.id];
  const tuples = items.map((item) => {
    deleteParams.push(item.target.kind, item.target.id);
    return `($${deleteParams.length - 1},$${deleteParams.length})`;
  });
  await getDb().execute(
    `DELETE FROM ry_discovery_suggestions WHERE source_kind=$1 AND source_id=$2 AND status='open'
     AND (target_kind,target_id) NOT IN (${tuples.join(",")})`,
    deleteParams,
  );
}

export async function generateDiscoverySuggestions(source: DiscoveryEntityRef, limit = DEFAULT_SUGGESTION_LIMIT): Promise<{
  source: DiscoveryEntitySummary;
  items: DiscoverySuggestionItem[];
  limit: number;
  persisted: boolean;
}> {
  validateEntityRef(source.kind, source.id);
  const boundedLimit = Math.max(1, Math.min(MAX_SUGGESTION_LIMIT, Math.trunc(Number(limit) || DEFAULT_SUGGESTION_LIMIT)));
  return withTransaction(async () => {
    await acquireLock(`discovery-suggestions:${entityKey(source.kind, source.id)}`);
    const sourceEntity = await getDiscoveryEntity(source.kind, source.id);
    if (!sourceEntity) throw new Error("Entity not found.");
    const [profile, keyphrases, snapshot, statuses] = await Promise.all([
      getProfile(source.kind, source.id),
      listKeyphrases(source.kind, source.id),
      createGraphSnapshot(true),
      suggestionStatuses(source),
    ]);
    const sourceTerms = extractProminentTerms({
      title: sourceEntity.title,
      content: sourceEntity.content,
      seo_title: profile?.seo_title,
      meta_description: profile?.meta_description,
      keyphrases: keyphrases.map((item) => item.phrase),
      synonyms: keyphrases.flatMap((item) => item.synonyms ?? []),
      limit: 120,
    });
    const sourceVector = vectorizeTerms(sourceTerms, snapshot.model);
    const publicSource = snapshot.byKey.get(entityKey(source.kind, source.id));
    const edges = publicSource ? await persistedLinks(snapshot) : [];
    const linked = new Set(edges.map((edge) => entityKey(edge.target_kind, edge.target_id)));
    const counts = linkCounts(snapshot, edges);
    const vectors = new Map(snapshot.entities.map((entity, index) => [entityKey(entity.kind, entity.id), snapshot.model.vectors[index]]));
    const candidates = snapshot.entities.filter((entity) => LINK_KINDS.includes(entity.kind as PersistedEntityKind)
      && entityKey(entity.kind, entity.id) !== entityKey(source.kind, source.id)
      && !linked.has(entityKey(entity.kind, entity.id))
      && !["dismissed", "inserted"].includes(statuses.get(entityKey(entity.kind, entity.id)) ?? ""))
      .map((entity) => {
        const vector = vectors.get(entityKey(entity.kind, entity.id))!;
        const shared = Array.from(sourceVector.entries())
          .map(([term, weight]) => ({ term, weight: weight * (vector.get(term) ?? 0) }))
          .filter((item) => item.weight > 0)
          .sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
        return {
          entity,
          cornerstone: entity.cornerstone,
          score: cosineSimilarity(sourceVector, vector),
          reason: shared.length ? `Shared prominent terms: ${shared.slice(0, 5).map((item) => item.term).join(", ")}` : "Related public content",
          anchor: (entity.title || shared[0]?.term || entity.slug).slice(0, MAX_ANCHOR_LENGTH),
        };
      });
    const ranked = rankDiscoveryCandidates(candidates, boundedLimit);
    const persist = !!publicSource && LINK_KINDS.includes(source.kind as PersistedEntityKind);
    const items: DiscoverySuggestionItem[] = ranked.map((candidate) => ({
      source: summary(publicSource ?? sourceEntity, profile, counts),
      target: summary(candidate.entity, candidate.entity, counts),
      score: candidate.score,
      reason: candidate.reason,
      anchor: candidate.anchor,
      status: "open",
      persisted: persist,
    }));
    if (persist) await saveSuggestions(source, items, now());
    return { source: summary(publicSource ?? sourceEntity, profile, counts), items, limit: boundedLimit, persisted: persist };
  });
}

export async function listDiscoverySuggestions(query: {
  source: DiscoveryEntityRef;
  status?: SuggestionStatus;
  page?: number;
  per_page?: number;
}): Promise<{ items: DiscoverySuggestionItem[]; pagination: DiscoveryPagination }> {
  const snapshot = await createGraphSnapshot(false);
  const source = snapshot.byKey.get(entityKey(query.source.kind, query.source.id));
  if (!source || !LINK_KINDS.includes(source.kind as PersistedEntityKind)) {
    return { items: [], pagination: { page: 1, per_page: 20, total: 0, pages: 1 } };
  }
  const params: unknown[] = [source.kind, source.id, MAX_STORED_SUGGESTIONS + 1];
  const statusSql = query.status ? "AND status=$4" : "";
  if (query.status) params.push(query.status);
  const rows = await getDb().many(
    `SELECT * FROM ry_discovery_suggestions WHERE source_kind=$1 AND source_id=$2 ${statusSql} ORDER BY score DESC,id ASC LIMIT $3`,
    params,
  );
  if (rows.length > MAX_STORED_SUGGESTIONS) throw new Error("Too many stored Discovery suggestions.");
  const edges = await persistedLinks(snapshot);
  const counts = linkCounts(snapshot, edges);
  const items = rows.map((row): DiscoverySuggestionItem | null => {
    const target = snapshot.byKey.get(entityKey(row.target_kind, Number(row.target_id)));
    return target ? {
      id: Number(row.id),
      source: summary(source, source, counts),
      target: summary(target, target, counts),
      score: Number(row.score),
      reason: row.reason,
      anchor: row.anchor,
      status: row.status as SuggestionStatus,
      persisted: true,
    } : null;
  }).filter((item): item is DiscoverySuggestionItem => !!item);
  const ranked = cornerstoneFirst(items.map((item) => ({ item, cornerstone: item.target.cornerstone, score: item.score })))
    .map(({ item }) => item);
  return paginate(ranked, query.page ?? 1, query.per_page ?? 20);
}

interface WorkoutOptions {
  kind?: DiscoveryEntityKind;
  language?: string;
  page?: number;
  per_page?: number;
}

async function workoutEntities(options: WorkoutOptions): Promise<{ snapshot: GraphSnapshot; edges: DiscoveryLinkEdge[]; counts: Map<string, { incoming: number; outgoing: number }> }> {
  const snapshot = await createGraphSnapshot(false);
  const edges = await persistedLinks(snapshot);
  return { snapshot, edges, counts: linkCounts(snapshot, edges) };
}

export async function listDiscoveryOrphans(options: WorkoutOptions & { candidates?: boolean }): Promise<{ items: DiscoveryEntitySummary[]; pagination: DiscoveryPagination }> {
  const { snapshot, counts } = await workoutEntities(options);
  const matches = (count: number) => options.candidates ? isOrphanCandidate(count) : isOrphan(count);
  const items = snapshot.entities.filter((entity) => (!options.kind || entity.kind === options.kind)
    && (!options.language || entity.language === options.language)
    && matches(counts.get(entityKey(entity.kind, entity.id))?.incoming ?? 0))
    .map((entity) => summary(entity, entity, counts));
  const ranked = cornerstoneFirst(items.map((item) => ({ item, cornerstone: item.cornerstone, score: -item.incoming_count })))
    .map(({ item }) => item);
  return paginate(ranked, options.page ?? 1, options.per_page ?? 20);
}

export async function listDiscoveryStaleCornerstones(options: WorkoutOptions): Promise<{ items: Array<DiscoveryEntitySummary & { stale_after_days: number; stale_days: number }>; pagination: DiscoveryPagination }> {
  const { snapshot, counts } = await workoutEntities(options);
  const currentTime = Date.now();
  const items = snapshot.entities.filter((entity) => (!options.kind || entity.kind === options.kind)
    && (!options.language || entity.language === options.language)
    && isStaleCornerstone({ cornerstone: entity.cornerstone, updated_at: entity.updated_at, stale_after_days: entity.stale_after_days }, currentTime))
    .map((entity) => ({
      ...summary(entity, entity, counts),
      stale_after_days: entity.stale_after_days,
      stale_days: Math.max(0, Math.floor((currentTime - Date.parse(entity.updated_at)) / 86400000)),
    }))
    .sort((a, b) => b.stale_days - a.stale_days || a.kind.localeCompare(b.kind) || a.id - b.id);
  return paginate(items, options.page ?? 1, options.per_page ?? 20);
}
