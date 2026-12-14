/**
 * Cross-origin resource sharing policy (Priority 9).
 *
 * The API answers only for origins the operator has explicitly named.
 * A wildcard is never emitted: with cookie-based sessions a `*` would let
 * any page on the internet read authenticated responses. Unknown origins
 * get no CORS header at all, so the browser blocks the call for us.
 *
 * Same-origin traffic is unaffected — browsers do not enforce CORS on it —
 * and requests without an `Origin` header (server-to-server, mobile) are
 * left alone.
 *
 * IMPORTANT: We do NOT reflect the request's own origin (requestOrigin)
 * into the allowed set. That would allow an attacker to bounce credentials
 * off any page that happens to hit the API. Only explicitly configured
 * origins are permitted.
 */

const ALLOWED_METHODS = "GET, POST, PATCH, PUT, DELETE, OPTIONS";
const ALLOWED_HEADERS = "content-type, authorization, x-csrf-token, x-rm-access-client";
const ALLOWED_HEADERS_LIST = "x-request-id";
const MAX_AGE = "600";

function configuredOrigins(): Set<string> {
  const out = new Set<string>();
  const hosts = [process.env.SITE_URL, process.env.NEXT_PUBLIC_SITE_URL, ...(process.env.CORS_ALLOWED_ORIGINS || "").split(",")];
  for (const host of hosts) {
    const value = (host || "").trim().replace(/\/+$/, "").toLowerCase();
    if (!value) continue;
    try {
      // Accept both bare hostnames and full URLs.
      const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      if (url.username || url.password) continue;
      out.add(url.origin.toLowerCase());
    } catch { /* an unusable entry is simply not an allowed origin */ }
  }
  return out;
}

/** Returns the value to echo back, or null when the caller may not read it. */
export function corsOriginFor(req: Request): string | null {
  const origin = (req.headers.get("origin") || "").trim();
  if (!origin) return null;
  const normalized = origin.replace(/\/+$/, "").toLowerCase();
  const allowed = configuredOrigins();
  // Do NOT add requestOrigin(req) — only explicitly configured origins are allowed.
  if (!allowed.has(normalized)) return null;
  return origin;
}

export function isPreflight(req: Request): boolean {
  return req.method.toUpperCase() === "OPTIONS" && !!req.headers.get("origin");
}

/** Headers applied to any API response that is allowed to cross origins. */
export function corsHeaders(origin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": MAX_AGE,
    "Access-Control-Expose-Headers": ALLOWED_HEADERS_LIST,
    Vary: "Origin",
  };
}

/** The preflight answer when the origin is allowed. */
export function preflightResponse(req: Request): Response | null {
  const origin = corsOriginFor(req);
  if (!origin) return new Response(null, { status: 204, headers: { Vary: "Origin" } });
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

/** Adds the policy to a response, leaving disallowed origins untouched. */
export function applyCors(req: Request, response: Response): Response {
  const origin = corsOriginFor(req);
  if (!origin) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}