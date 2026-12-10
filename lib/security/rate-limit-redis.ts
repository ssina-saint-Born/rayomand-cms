/**
 * Distributed Rate Limiter using Redis.
 * Provides rate limiting that works across multiple app instances.
 *
 * If Redis is unavailable the limiter falls back to an in-process memory
 * store so requests are never refused just because caching is down. The
 * memory fallback is per-instance, so under a real load balancer it is a
 * coarse backstop rather than an exact global count.
 */

import { getRedisClient } from "@/lib/cache/redis-cache";

const DEFAULT_LIMIT = 100;
const WINDOW_MS = 60_000;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetTime: number;
  total: number;
  retryAfter?: number;
}

function windowStart(): number {
  return Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
}

function memoryFallback(
  identifier: string,
  maxRequests: number,
  windowMs: number
): RateLimitResult {
  const store = ((globalThis as any).__rateLimitStore as Map<string, { count: number; at: number }>) || new Map();
  (globalThis as any).__rateLimitStore = store;

  const win = windowStart();
  const key = `${identifier}:${win}`;
  const current = store.get(key) || { count: 0, at: win };
  if (current.at !== win) {
    current.count = 0;
    current.at = win;
  }
  current.count++;
  store.set(key, current);

  return {
    allowed: current.count <= maxRequests,
    remaining: Math.max(0, maxRequests - current.count),
    resetTime: win + windowMs,
    total: maxRequests,
  };
}

export async function checkRateLimit(
  identifier: string,
  options: { windowMs?: number; maxRequests?: number } = {}
): Promise<RateLimitResult> {
  const maxRequests = options.maxRequests ?? DEFAULT_LIMIT;
  const windowMs = options.windowMs ?? WINDOW_MS;
  const key = `ratelimit:${identifier}:${windowStart()}`;

  try {
    const redis = await getRedisClient();
    if (!redis) {
      return memoryFallback(identifier, maxRequests, windowMs);
    }

    const count = await redis.incr(key);
    if (count === 1) {
      await redis.pExpire(key, windowMs);
    }

    if (count > maxRequests) {
      const ttl = await redis.pTTL(key);
      return {
        allowed: false,
        remaining: 0,
        resetTime: Date.now() + (ttl > 0 ? ttl : windowMs),
        total: maxRequests,
        retryAfter: Math.ceil(ttl / 1000),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - count),
      resetTime: Date.now() + windowMs,
      total: maxRequests,
    };
  } catch (error) {
    console.error("Rate limit error:", error);
    return memoryFallback(identifier, maxRequests, windowMs);
  }
}
