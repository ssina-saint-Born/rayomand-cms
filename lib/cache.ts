// Shared cache vocabulary for CMS reads and mutations. Tag/policy builders are
// pure; Next.js cache functions are imported only when an invalidation runs so
// DB-free unit tests never need a Next request/store context.

export type CacheVisibility = "public" | "private";

export interface EntityCacheContext {
  locale: string;
  entityType: string;
  entityId: string | number;
  visibility?: CacheVisibility;
}

export interface ConfigCacheContext {
  locale?: string;
  scope?: string;
  visibility?: CacheVisibility;
}

export interface ViewCacheContext {
  locale: string;
  viewId: string | number;
  entityType?: string;
  visibility?: CacheVisibility;
}

export interface LayoutCacheContext {
  locale: string;
  layoutId: string | number;
  visibility?: CacheVisibility;
}

export interface CacheContext {
  locale?: string;
  entityType?: string;
  entityId?: string | number;
  config?: string;
  view?: string | number;
  layout?: string | number;
  visibility?: CacheVisibility;
}

export type CacheContextInput = CacheContext | EntityCacheContext | ConfigCacheContext | ViewCacheContext | LayoutCacheContext;

export interface CachePolicy {
  maxAge: number;
  staleWhileRevalidate: number;
  tags: string[];
  cacheControl: string;
}

export const CACHE_MAX_AGE = Object.freeze({
  config: 60,
  entity: 300,
  view: 300,
  layout: 900,
  locale: 600,
});

const PREFIX = "cms:v1";
const GLOBAL_CONFIG_TAG = `${PREFIX}:config`;
const GLOBAL_VIEW_TAG = `${PREFIX}:view`;
const GLOBAL_LAYOUT_TAG = `${PREFIX}:layout`;

function segment(value: string, name: string): string {
  // Control characters are rejected before trimming: a trailing newline would
  // otherwise collapse into the same tag as the clean value.
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid cache ${name}.`);
  const clean = value.trim();
  if (!clean) throw new Error(`Invalid cache ${name}.`);
  if (clean.length > 160) throw new Error(`Cache ${name} is too long.`);
  return encodeURIComponent(clean);
}

function idSegment(value: string | number, name: string): string {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new Error(`Invalid cache ${name}.`);
  }
  return segment(String(value), name);
}

export function entityCacheContext(locale: string, entityType: string, entityId: string | number): EntityCacheContext {
  // Validate now, at the call site, rather than during a later cache write.
  segment(locale, "locale");
  segment(entityType, "entity type");
  idSegment(entityId, "entity id");
  return { locale, entityType, entityId };
}

export function configCacheContext(locale?: string, scope = "modeling"): ConfigCacheContext {
  if (locale !== undefined) segment(locale, "locale");
  segment(scope, "config scope");
  return { locale, scope };
}

export function viewCacheContext(locale: string, viewId: string | number): ViewCacheContext {
  segment(locale, "locale");
  idSegment(viewId, "view id");
  return { locale, viewId };
}

export function layoutCacheContext(locale: string, layoutId: string | number): LayoutCacheContext {
  segment(locale, "locale");
  idSegment(layoutId, "layout id");
  return { locale, layoutId };
}

export function localeCacheTag(locale: string): string {
  return `${PREFIX}:locale:${segment(locale, "locale")}`;
}

export function entityTypeCacheTag(entityType: string, locale?: string): string {
  const type = segment(entityType, "entity type");
  return locale === undefined
    ? `${PREFIX}:entity-type:${type}`
    : `${PREFIX}:entity-type:${segment(locale, "locale")}:${type}`;
}

export function entityCacheTag(locale: string, entityType: string, entityId: string | number): string {
  return `${entityTypeCacheTag(entityType, locale)}:id:${idSegment(entityId, "entity id")}`;
}

export function configCacheTag(locale?: string, scope = "modeling"): string {
  const config = segment(scope, "config scope");
  return locale === undefined
    ? `${GLOBAL_CONFIG_TAG}:${config}`
    : `${GLOBAL_CONFIG_TAG}:${segment(locale, "locale")}:${config}`;
}

export function viewCacheTag(locale: string, viewId: string | number): string {
  return `${GLOBAL_VIEW_TAG}:${segment(locale, "locale")}:${idSegment(viewId, "view id")}`;
}

export function layoutCacheTag(locale: string, layoutId: string | number): string {
  return `${GLOBAL_LAYOUT_TAG}:${segment(locale, "locale")}:${idSegment(layoutId, "layout id")}`;
}

function normalizeContext(input: CacheContextInput): CacheContext {
  const visibility = "visibility" in input ? { visibility: input.visibility } : {};
  if ("scope" in input) return { locale: input.locale, config: input.scope, ...visibility };
  if ("viewId" in input) return { locale: input.locale, view: input.viewId, entityType: input.entityType, ...visibility };
  if ("layoutId" in input) return { locale: input.locale, layout: input.layoutId, ...visibility };
  return input;
}

/** All applicable coarse and fine-grained tags, in stable deduplicated order. */
export function cacheContextTags(input: CacheContextInput): string[] {
  const context = normalizeContext(input);
  const tags: string[] = [];
  if (context.locale !== undefined) tags.push(localeCacheTag(context.locale));
  if (context.entityType !== undefined) {
    if (context.locale !== undefined) tags.push(entityTypeCacheTag(context.entityType));
    tags.push(entityTypeCacheTag(context.entityType, context.locale));
    if (context.entityId !== undefined) {
      if (context.locale === undefined) throw new Error("An entity cache tag requires a locale.");
      tags.push(entityCacheTag(context.locale, context.entityType, context.entityId));
    }
  } else if (context.entityId !== undefined) {
    throw new Error("An entity cache tag requires an entity type.");
  }
  if (context.config !== undefined) {
    tags.push(GLOBAL_CONFIG_TAG, configCacheTag(undefined, context.config));
    if (context.locale !== undefined) tags.push(configCacheTag(context.locale, context.config));
  }
  if (context.view !== undefined) {
    if (context.locale === undefined) throw new Error("A view cache tag requires a locale.");
    tags.push(GLOBAL_VIEW_TAG, viewCacheTag(context.locale, context.view));
  }
  if (context.layout !== undefined) {
    if (context.locale === undefined) throw new Error("A layout cache tag requires a locale.");
    tags.push(GLOBAL_LAYOUT_TAG, layoutCacheTag(context.locale, context.layout));
  }
  return [...new Set(tags)];
}

/** Shared browser/CDN policy. Authenticated/editor responses are never cached. */
export function cachePolicy(context: CacheContextInput): CachePolicy {
  const resolved = normalizeContext(context);
  const tags = cacheContextTags(resolved);
  if (resolved.visibility === "private") {
    return { maxAge: 0, staleWhileRevalidate: 0, tags, cacheControl: "private, no-store" };
  }
  const maxAge = Math.min(
    CACHE_MAX_AGE.locale,
    resolved.config !== undefined ? CACHE_MAX_AGE.config : CACHE_MAX_AGE.entity,
    resolved.view !== undefined ? CACHE_MAX_AGE.view : CACHE_MAX_AGE.entity,
    resolved.layout !== undefined ? CACHE_MAX_AGE.layout : CACHE_MAX_AGE.entity,
  );
  const staleWhileRevalidate = maxAge < CACHE_MAX_AGE.entity ? 30 : 60;
  return {
    maxAge,
    staleWhileRevalidate,
    tags,
    cacheControl: `public, max-age=${maxAge}, s-maxage=${maxAge}, stale-while-revalidate=${staleWhileRevalidate}`,
  };
}

function assertPath(path: string): void {
  if (!path.startsWith("/") || /[\u0000-\u001f\u007f]/.test(path)) throw new Error("Invalid cache path.");
}

async function nextCache() {
  return import("next/cache");
}

/** Invalidate one context, and optionally its concrete localized route. */
export async function invalidateCache(context: CacheContextInput, path?: string): Promise<void> {
  const tags = cacheContextTags(context);
  if (path !== undefined) assertPath(path);
  const { revalidateTag, revalidatePath } = await nextCache();
  for (const tag of tags) revalidateTag(tag);
  if (path !== undefined) revalidatePath(path);
}

/** For post/page/product/media mutations after a successful commit. */
export async function invalidateEntityCache(
  locale: string,
  entityType: string,
  entityId: string | number,
  path?: string,
): Promise<void> {
  await invalidateCache(entityCacheContext(locale, entityType, entityId), path);
}

/** For archive/list changes where no single entity id is available. */
export async function invalidateEntityTypeCache(locale: string, entityType: string, path?: string): Promise<void> {
  await invalidateCache({ locale, entityType }, path);
}

/** For settings, languages, fields, workflows, views, and layout changes. */
export async function invalidateConfigCache(
  locales: readonly string[] = [],
  paths: readonly string[] = ["/", "/studio/config"],
): Promise<void> {
  const uniqueLocales = [...new Set(locales.map((locale) => locale.trim()).filter(Boolean))];
  const uniquePaths = [...new Set(paths)];
  uniquePaths.forEach(assertPath);
  const tags = new Set<string>([
    GLOBAL_CONFIG_TAG,
    configCacheTag(),
    GLOBAL_VIEW_TAG,
    GLOBAL_LAYOUT_TAG,
  ]);
  for (const locale of uniqueLocales) {
    segment(locale, "locale");
    tags.add(localeCacheTag(locale));
    tags.add(configCacheTag(locale));
  }
  const { revalidateTag, revalidatePath } = await nextCache();
  for (const tag of tags) revalidateTag(tag);
  for (const path of uniquePaths) revalidatePath(path);
}

/**
 * Run a pure database read through Next.js's tag-based cache.
 *
 * The callback must not touch request state (cookies, headers, the current
 * user) or write anything: a stored entry is shared by every visitor of the
 * tagged contexts. Private/auth-dependent reads return the raw callback.
 */
export async function cachedRead<T>(
  key: readonly (string | number)[],
  context: CacheContextInput,
  read: () => Promise<T>,
): Promise<T> {
  const policy = cachePolicy(context);
  if (policy.maxAge <= 0) return read();
  const { unstable_cache } = await import("next/cache");
  const cacheKey = [PREFIX, "read", ...key.map((part) => String(part))];
  return unstable_cache(read, cacheKey, { tags: policy.tags, revalidate: policy.maxAge })();
}

/** Stamp an API response with the shared cache policy for its context. */
export function withCachePolicy(response: Response, context: CacheContextInput): Response {
  response.headers.set("Cache-Control", cachePolicy(context).cacheControl);
  return response;
}
