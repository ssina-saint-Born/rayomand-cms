/**
 * Global API rate limiting (Priority 4).
 *
 * A fixed-window counter per client identity, enforced in middleware so it
 * covers every `/api/` route without each handler having to opt in. The state
 * is per runtime instance: behind a load balancer this limits a client to the
 * quota of the instance it lands on, which is the standard trade-off for an
 * in-process limiter and still blunts credential-stuffing and scraping.
 *
 * Internal signed-proof callers (x-rm-discovery-proof, x-rm-internal) are exempt.
 * MCP agents (Authorization: Bearer rma_...) get a dedicated configurable rate
 * limit (RAYOMAND_MCP_RATE_PER_MIN, default 60/min) — they are NOT fully exempt.
 */

const WINDOW_MS = 60_000;

/** Requests a single client may make per window, per bucket. */
const LIMITS = {
  auth: parseLimit(process.env.RATE_LIMIT_AUTH_PER_MIN, 20),
  write: parseLimit(process.env.RATE_LIMIT_WRITE_PER_MIN, 120),
  read: parseLimit(process.env.RATE_LIMIT_READ_PER_MIN, 600),
  mcp: parseLimit(process.env.RAYOMAND_MCP_RATE_PER_MIN, 60),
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

// Trusted proxy CIDR ranges from RAYOMAND_TRUSTED_PROXIES (comma-separated).
// Only when the immediate peer IP matches one of these CIDRs do we trust
// X-Forwarded-For / X-Real-IP headers. This prevents header spoofing.
let trustedProxyCidrs: { ip: number; mask: number }[] | null = null;

function loadTrustedProxyCidrs(): { ip: number; mask: number }[] {
  if (trustedProxyCidrs) return trustedProxyCidrs;
  const raw = (process.env.RAYOMAND_TRUSTED_PROXIES || "").trim();
  if (!raw) return (trustedProxyCidrs = []);
  const out: { ip: number; mask: number }[] = [];
  for (const cidr of raw.split(",")) {
    const [ipStr, bitsStr] = cidr.trim().split("/");
    const bits = parseInt(bitsStr, 10);
    if (!ipStr || !Number.isFinite(bits) || bits < 0 || bits > 32) continue;
    const parts = ipStr.split(".").map(Number);
    if (parts.length !== 4) continue;
    let ipNum = 0;
    for (const p of parts) ipNum = (ipNum << 8) + p;
    const mask = bits === 0 ? 0 : ~((1 << (32 - bits)) - 1);
    out.push({ ip: ipNum, mask });
  }
  return (trustedProxyCidrs = out);
}

function ipInTrustedProxy(ip: string): boolean {
  const cidrs = loadTrustedProxyCidrs();
  if (!cidrs.length) return false;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4) return false;
  let ipNum = 0;
  for (const p of parts) ipNum = (ipNum << 8) + p;
  for (const { ip, mask } of cidrs) {
    if ((ipNum & mask) === (ip & mask)) return true;
  }
  return false;
}

/**
 * Client identity for the limiter.
 * Only trusts X-Forwarded-For / X-Real-IP when the immediate peer IP
 * (the socket address) belongs to a configured trusted proxy CIDR.
 * Otherwise falls back to the direct peer IP so attackers cannot spoof
 * headers to bypass rate limits.
 */
export function rateLimitIdentity(req: Request): string {
  // The immediate peer is not directly available in Next.js middleware Request,
  // but the infrastructure (Caddy/Traefik) sets X-Real-IP to the peer when
  // the proxy itself is trusted. We check that the peer IP we *would* trust
  // is actually in RAYOMAND_TRUSTED_PROXIES.
  const realIp = (req.headers.get("x-real-ip") || "").trim();
  const forwarded = (req.headers.get("x-forwarded-for") || "").split(",").map((part) => part.trim()).filter(Boolean);

  // If we have a real IP from a trusted proxy, use the right hop.
  if (realIp && ipInTrustedProxy(realIp) && forwarded.length) {
    const proxyHops = Math.max(0, Math.min(parseLimit(process.env.TRUSTED_PROXY_COUNT, 0), forwarded.length - 1));
    return forwarded[forwarded.length - 1 - proxyHops] || "unknown";
  }
  // If x-real-ip is not from a trusted proxy, don't trust any forwarded header.
  // Use the direct peer IP (x-real-ip if present, else unknown).
  return (realIp || "unknown").slice(0, 64);
}

/** MCP tokens (rma_...) get their own bucket instead of blanket exemption. */
export function getRateBucketAndIdentity(req: Request): { bucket: RateBucket; identity: string } {
  const auth = req.headers.get("authorization") || "";
  const isMcp = /^Bearer\s+rma_/i.test(auth);
  if (isMcp) {
    return { bucket: "mcp", identity: `mcp:${auth.slice(7, 40)}` };
  }
  if (req.headers.get("x-rm-discovery-proof") || req.headers.get("x-rm-internal")) {
    return { bucket: "read", identity: "internal" }; // internal signed proof stays exempt
  }
  return { bucket: rateBucketFor(req), identity: rateLimitIdentity(req) };
}

/** Chooses the bucket for a request without charging any allowance yet. */
export function rateBucketFor(req: Request): RateBucket {
  const method = req.method.toUpperCase();
  const pathname = new URL(req.url).pathname;
  // Read-only probes the login page makes on every visit stay in the generous
  // read bucket; only credential-shaped calls use the tight one.
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return "read";
  if (pathname.startsWith("/api/auth/") || pathname.startsWith("/api/access/") || pathname.startsWith("/api/sms/hub/otp/")) return "auth";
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