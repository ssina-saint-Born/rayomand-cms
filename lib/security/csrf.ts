import { verifyDiscoveryInternalRequest } from "../discovery/internal";

/**
 * CSRF protection for state-changing requests (Priority 2).
 *
 * A double-submit token: the server issues an HMAC-signed cookie that mirrors a
 * value the client must repeat in the `x-csrf-token` header. A cross-site page
 * can read neither of them, because the cookie is HttpOnly and the header is
 * only reachable from same-origin script.
 *
 * Web Crypto (crypto.subtle) is used so the module also runs in the Edge
 * middleware runtime. SESSION_SECRET is used when set; otherwise a
 * domain-separated key derived from MAIL_SESSION_SECRET is used. The module
 * fails closed when neither secret is configured.
 */

const COOKIE_NAME = "rm_csrf";
const HEADER_NAME = "x-csrf-token";
const TOKEN_TTL_MS = 4 * 60 * 60 * 1000;

const encoder = new TextEncoder();

function secret(): string {
  const sessionSecret = process.env.SESSION_SECRET?.trim();
  if (sessionSecret) return sessionSecret;
  const mailSecret = process.env.MAIL_SESSION_SECRET?.trim();
  if (mailSecret) return `rayomand:csrf:v1:${mailSecret}`;
  throw new Error("CSRF secret is not configured: set SESSION_SECRET or MAIL_SESSION_SECRET.");
}

async function sign(value: string, at: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${value}:${at}`));
  return Array.from(new Uint8Array(signature)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function timingSafe(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
}
  return diff === 0;
}

/** A token like `random:issuedAt:hmac`. */
export async function generateCsrfToken(): Promise<string> {
  const at = Date.now();
  const value = randomToken();
  return `${value}:${at}:${await sign(value, at)}`;
}

/**
 * Verify a submitted token against the cookie value. Returns null on success,
 * or an error message. Tokens are accepted for a limited window so a stolen
 * copy cannot be replayed forever.
 */
export async function verifyCsrfToken(cookieToken: string | undefined | null, headerToken: string | undefined | null): Promise<string | null> {
  const a = (cookieToken || "").trim();
  const b = (headerToken || "").trim();
  if (!a || !b) return "Missing CSRF token.";
  if (!timingSafe(a, b)) return "CSRF token mismatch.";

  const parts = a.split(":");
  if (parts.length !== 3) return "Malformed CSRF token.";
  const [value, atText, sig] = parts;
  const at = Number(atText);
  if (!Number.isFinite(at) || at <= 0 || at > Date.now() + 60_000) return "Malformed CSRF token.";
  if (Date.now() - at > TOKEN_TTL_MS) return "CSRF token expired.";
  const expected = await sign(value, at);
  if (!timingSafe(sig, expected)) return "Invalid CSRF token signature.";
  return null;
}

/**
 * Enforce CSRF for a mutating request. Safe methods (GET/HEAD/OPTIONS) and
 * requests carrying a valid MCP bearer token or a signed internal proof are
 * exempt, since those are already authenticated by other strong means.
 */
export async function csrfGuard(req: Request, opts?: { verifiedInternalProof?: boolean }): Promise<Response | null> {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;

  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") || "");
  if (bearer) return null;

  // Authenticated webhooks and internal callers are not browser requests.
  const pathname = new URL(req.url).pathname;
  if (pathname === "/api/discovery/redirect-hits") {
    const verified = opts?.verifiedInternalProof === true
      || (opts?.verifiedInternalProof === undefined && await verifyDiscoveryInternalRequest(req));
    if (verified) return null;
  }

  // Public auth flows prove identity with the request itself (password, OTP,
  // reset codes) and have no session to protect yet. Mobile sign-in is the
  // same shape: a native client with no cookie proving identity with a password.
  const PUBLIC_AUTH = [
    "/api/auth/", "/api/mobile/auth", "/api/csrf", "/api/public/", "/api/content/contact",
    "/api/access/authenticate", "/api/access/login/", "/api/access/auth/forgot/",
  ];
  if (PUBLIC_AUTH.some((p) => pathname === p || pathname.startsWith(p))) return null;

  const cookieHeader = req.headers.get("cookie") || "";
  const cookieMatch = cookieHeader.match(new RegExp(`(^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  let cookieToken: string | null = null;
  if (cookieMatch) {
    try {
      cookieToken = decodeURIComponent(cookieMatch[2]);
    } catch {
      cookieToken = null;
    }
  }

  const submittedToken = req.headers.get(HEADER_NAME);
  const error = await verifyCsrfToken(cookieToken, submittedToken);
  if (error) {
    return Response.json(
      { error, message_key: error, code: 403 },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
}
  return null;
}

export const CSRF_COOKIE_NAME = COOKIE_NAME;
export const CSRF_HEADER_NAME = HEADER_NAME;

/** Cookie attributes; called from a route handler that is issuing a token. */
export function csrfCookie() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TOKEN_TTL_MS / 1000,
  };
}