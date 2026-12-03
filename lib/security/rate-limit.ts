/**
 * Global API rate limiting (Priority 4).
 *
 * A fixed-window counter per client identity, enforced in middleware so it
 * covers every `/api/` route without each handler having to opt in. The state
 * is per runtime instance: behind a load balancer this limits a client to the
 * quota of the instance it lands on, which is the standard trade-off for an
 * in-process limiter and still blunts credential-stuffing and scraping.
 *
 * Endpoints that prove identity with a bearer token (MCP agents, mobile) or
 * with the internal signed proof are exempt — those callers are trusted
 * machines, not browsers.
 */

const WINDOW_MS = 60_000;

/** Requests a single client may make per window, per bucket. */
const LIMITS = {
  auth: parseLimit(process.env.RATE_LIMIT_AUTH_PER_MIN, 20),
  write: parseLimit(process.env.RATE_LIMIT_WRITE_PER_MIN, 120),
  read: parseLimit(process.env.RATE_LIMIT_READ_PER_MIN, 600),
} as const;

function parseLimit(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

type Window = { start: number; count: number };
const windows = new Map<string, Window>();

/** Fixed windows are dropped once they lapse so the map cannot grow forever. */
const SWEEP_EVERY = 256;
let sinceSweep = 0;

function sweep(now: number): void {
  if (sinceSweep++ < SWEEP_EVERY) return;
  for (const [key, window] of windows) if (now - window.start >= WINDOW_MS) windows.delete(key);
  sinceSweep = 0;
}

export type RateBucket = keyof typeof LIMITS;

/**
 * Client identity for the limiter. The first `x-forwarded-for` hop is the
 * client only when the site is not behind a proxy chain; `TRUSTED_PROXY_COUNT`
 * selects the correct hop for deployments that add their own.
 */
export function rateLimitIdentity(req: Request): string {
  const forwarded = (req.headers.get("x-forwarded-for") || "").split(",").map((part) => part.trim()).filter(Boolean);
  if (forwarded.length) {
    const proxyHops = Math.max(0, Math.min(parseLimit(process.env.TRUSTED_PROXY_COUNT, 0), forwarded.length - 1));
    return forwarded[forwarded.length - 1 - proxyHops] || "unknown";
  }
  return (req.headers.get("x-real-ip") || "unknown").slice(0, 64);
}

/** Chooses the bucket for a request without charging any allowance yet. */
export function rateBucketFor(req: Request): RateBucket {
  const method = req.method.toUpperCase();
  const pathname = new URL(req.url).pathname;
  // Read-only probes the login page makes on every visit stay in the generous
  // read bucket; only credential-shaped calls use the tight one.
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return "read";
  if (pathname.startsWith("/api/auth/") || pathname.startsWith("/api/access/")) return "auth";
  return "write";
}

export type RateDecision = { allowed: boolean; limit: number; remaining: number; resetSeconds: number };

/** Charges one request and reports whether the caller is still inside quota. */
export function consumeRateToken(identity: string, bucket: RateBucket, now = Date.now()): RateDecision {
  const limit = LIMITS[bucket];
  const key = `${identity}|${bucket}`;
  const current = windows.get(key);
  if (!current || now - current.start >= WINDOW_MS) {
    windows.set(key, { start: now, count: 1 });
    sweep(now);
    return { allowed: true, limit, remaining: limit - 1, resetSeconds: Math.ceil(WINDOW_MS / 1000) };
  }
  current.count += 1;
  const remaining = Math.max(0, limit - current.count);
  const resetSeconds = Math.max(1, Math.ceil((current.start + WINDOW_MS - now) / 1000));
  return { allowed: current.count <= limit, limit, remaining, resetSeconds };
}

/** Buckets an exempt (non-browser) caller must not be charged for. */
export function isRateLimitExempt(req: Request): boolean {
  const authorization = req.headers.get("authorization") || "";
  if (/^Bearer\s+.+/i.test(authorization)) return true;
  if (req.headers.get("x-rm-discovery-proof") || req.headers.get("x-rm-internal")) return true;
  return false;
}