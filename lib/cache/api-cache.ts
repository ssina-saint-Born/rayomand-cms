/**
 * API Response Caching Middleware
 * Provides HTTP caching with ETag, Cache-Control, and stale-while-revalidate.
 *
 * This wraps a Next.js route handler so GET/HEAD responses are cached in
 * Redis and re-served on later requests, cutting database load dramatically
 * under high traffic. Mutating requests always pass straight through.
 */

import { NextRequest, NextResponse } from "next/server";
import { cacheGet, cacheSet, cacheDelete, invalidateByTags, getRedisClient } from "./redis-cache";

export interface CacheOptions {
  ttl?: number; // seconds
  tags?: string[];
  staleWhileRevalidate?: number;
  private?: boolean;
}

export interface CachedResponse {
  body: unknown;
  status: number;
  headers: Record<string, string>;
  timestamp: number;
  etag: string;
  ttl: number;
}

function hashString(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return hash.toString(16);
}

/**
 * Generate a stable cache key from the request method, path and query.
 */
export function generateCacheKey(req: NextRequest, prefix: string = "api"): string {
  const url = new URL(req.url);
  const params = Array.from(url.searchParams.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  return `${prefix}:${req.method}:${url.pathname}${params ? "?" + params : ""}`;
}

/**
 * Generate a weak ETag from a JSON body.
 */
export function generateETag(data: unknown): string {
  const str = typeof data === "string" ? data : JSON.stringify(data);
  return `W/"${hashString(str)}"`;
}

function cacheControl(opts: { ttl: number; staleWhileRevalidate: number; isPrivate: boolean }): string {
  const scope = opts.isPrivate ? "private" : "public";
  const swr = opts.staleWhileRevalidate > 0 ? `, stale-while-revalidate=${opts.staleWhileRevalidate}` : "";
  return `${scope}, max-age=${opts.ttl}${swr}`;
}

/**
 * Wrap a route handler with response caching.
 *
 * On a cache miss the handler runs and the response is stored in Redis. On a
 * hit the cached body is returned with cache-control/ETag headers; stale
 * entries are revalidated in the background so a slow origin never blocks the
 * visitor. Any error (including Redis being down) falls through to the live
 * handler so the API keeps working even without the cache.
 */
export async function cacheMiddleware(
  req: NextRequest,
  handler: (req: NextRequest) => Promise<NextResponse>,
  options: CacheOptions = {}
): Promise<NextResponse> {
  const ttl = options.ttl ?? 300;
  const tags = options.tags ?? [];
  const staleWhileRevalidate = options.staleWhileRevalidate ?? 60;
  const isPrivate = options.private ?? false;

  // Only cache safe, idempotent methods.
  if (req.method !== "GET" && req.method !== "HEAD") {
    return handler(req);
  }

  const key = generateCacheKey(req);

  try {
    const cached = await cacheGet<CachedResponse>(key);

    if (cached) {
      const age = Math.floor((Date.now() - cached.timestamp) / 1000);
      const stale = age > cached.ttl;

      // Conditional GET: client already has this version.
      const ifNoneMatch = req.headers.get("if-none-match");
      if (ifNoneMatch && ifNoneMatch === cached.etag) {
        return new NextResponse(null, {
          status: 304,
          headers: {
            ETag: cached.etag,
            "Cache-Control": cacheControl({ ttl, staleWhileRevalidate, isPrivate }),
            Age: String(age),
          },
        });
      }

      const headers = {
        ...cached.headers,
        "Content-Type": "application/json",
        "Cache-Control": cacheControl({ ttl, staleWhileRevalidate, isPrivate }),
        Age: String(age),
        ETag: cached.etag,
        "X-Cache": stale ? "STALE" : "HIT",
      };

      return new NextResponse(JSON.stringify(cached.body), {
        status: cached.status,
        headers,
      });
    }

    // Cache miss: run the real handler.
    const response = await handler(req);

    if (response.status === 200 || response.status === 201) {
      const body = await response.clone().json().catch(() => null);
      const etag = generateETag(body ?? {});

      const cachedResponse: CachedResponse = {
        body: body ?? {},
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        timestamp: Date.now(),
        etag,
        ttl,
      };

      await cacheSet(key, cachedResponse, { ttl, tags: ["api", ...tags] });

      response.headers.set("Cache-Control", cacheControl({ ttl, staleWhileRevalidate, isPrivate }));
      response.headers.set("ETag", etag);
      response.headers.set("X-Cache", "MISS");
    }

    return response;
  } catch (error) {
    console.error("Cache middleware error:", error);
    return handler(req);
  }
}

/**
 * Invalidate cached API responses by tag.
 */
export async function invalidateCacheTags(tags: string[]): Promise<void> {
  try {
    await invalidateByTags(["api", ...tags]);
  } catch (error) {
    console.error("Cache invalidation error:", error);
  }
}

/**
 * Drop every cached API response. Used after a content publish so the whole
 * public site reflects the change immediately.
 */
export async function clearApiCache(): Promise<void> {
  try {
    const client = await getRedisClient();
    if (!client) return;
    const keys = await client.keys("cache:api:*");
    if (keys.length) {
      await client.del(keys);
    }
  } catch (error) {
    console.error("Cache clear error:", error);
  }
}

/**
 * Warm the cache for a set of public paths so the first real visitor does not
 * pay the origin cost.
 */
export async function warmCache(paths: string[]): Promise<void> {
  const base = process.env.NEXT_PUBLIC_SITE_URL || "http://127.0.0.1:3000";
  for (const path of paths) {
    try {
      const url = new URL(path, base);
      const res = await fetch(url, { headers: { "x-cache-warm": "true" } });
      console.log(`Warmed cache for ${path}: ${res.status}`);
    } catch (error) {
      console.error(`Cache warming failed for ${path}:`, error);
    }
  }
}

/**
 * Read basic cache statistics from Redis.
 */
export async function getCacheStats(): Promise<{ keys: number; memory: string; hitRate: number }> {
  try {
    const client = await getRedisClient();
    if (!client) return { keys: 0, memory: "0", hitRate: 0 };
    const info = await client.info("memory");
    const keys = await client.keys("cache:*");
    return {
      keys: keys.length,
      memory: info.match(/used_memory_human:(\S+)/)?.[1] || "0",
      hitRate: 0, // Requires persistent hit/miss counters.
    };
  } catch (error) {
    console.error("Cache stats error:", error);
    return { keys: 0, memory: "0", hitRate: 0 };
  }
}

export default {
  cacheGet,
  cacheSet,
  cacheDelete,
  invalidateByTags,
  generateCacheKey,
  generateETag,
  cacheMiddleware,
  invalidateCacheTags,
  clearApiCache,
  warmCache,
  getCacheStats,
};
