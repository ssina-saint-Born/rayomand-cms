import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { newClientToken, signClientToken, verifyClientToken } from "@/lib/access/client-token";
import { resolveDiscoveryRedirect, type DiscoveryRoutingMap } from "@/lib/discovery/redirects/resolve";
import { signDiscoveryInternalBody, verifyDiscoveryInternalRequest } from "@/lib/discovery/internal";
import { csrfGuard } from "@/lib/security/csrf";
import { applyCors, isPreflight, preflightResponse } from "@/lib/security/cors";
import { consumeRateToken, getRateBucketAndIdentity, type RateBucket } from "@/lib/security/rate-limit";
import { activeFrontend, frontendTarget } from "@/lib/theme/frontend-route";

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Priority 1 — CSP is built here because only middleware can mint the nonce
 * that root layout forwards to Next.js. Next adds that nonce to every script it
 * renders, so `strict-dynamic` keeps inline bootstrap working with no
 * `unsafe-inline` and no `unsafe-eval` anywhere.
 */
/**
 * Whether this install actually serves over HTTPS. `upgrade-insecure-requests`
 * must stay off a plain-HTTP site: browsers treat every subresource on an
 * untrustworthy origin (a public IP without TLS) as upgradable, so the
 * directive turns every stylesheet and script into an https:// request the
 * server cannot answer and the page renders unstyled.
 */
function siteIsSecure(req: NextRequest): boolean {
  if (req.nextUrl.protocol === "https:") return true;
  const configured = process.env.PUBLIC_ORIGIN?.trim();
  if (configured) {
    try {
      return new URL(configured).protocol === "https:";
    } catch {
      return false;
    }
  }
  return false;
}

/** Defense-in-depth security headers for HTML/app responses. */
function securityHeaders(secure: boolean): Record<string, string> {
  const h: Record<string, string> = {
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
  // HSTS only when actually on HTTPS (avoid locking out HTTP installs).
  if (secure) {
    h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return h;
}

function cspFor(nonce: string, isApi: boolean, isAdmin: boolean, secure: boolean): string {
  // `next dev` injects the react-refresh runtime, which evaluates code with
  // `new Function` to keep Fast Refresh working. Production builds do not
  // contain that runtime, so the relaxed source is limited to development.
  const devEval = process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'";
  const script = `'self' 'nonce-${nonce}' 'strict-dynamic'${devEval}`;
  const directives: Record<string, string> = {
    "default-src": "'self'",
    "script-src": script,
    "style-src": `'self' 'nonce-${nonce}'`,
    // A nonce cannot cover HTML style attributes, so style elements stay
    // nonce-locked while attributes are opted out on their own.
    "style-src-attr": "'unsafe-inline'",
    "img-src": "'self' data: https:",
    "font-src": "'self' data:",
    "connect-src": "'self'",
    "frame-ancestors": "'none'",
    "frame-src": "'none'",
    "object-src": "'none'",
    "base-uri": "'self'",
    "form-action": "'self'",
    ...(secure ? { "upgrade-insecure-requests": "" } : {}),
  };
  if (isApi || isAdmin) {
    // JSON responses and the admin tooling need a little more room to talk to
    // its own services; scripts stay fully locked down either way.
    directives["connect-src"] = "'self' https:";
    if (isAdmin) directives["script-src"] = `${script}`;
  }
  return Object.entries(directives).map(([k, v]) => (v ? `${k} ${v}` : k)).join("; ");
}

/**
 * Policy for a page served from an installed front-end package.
 *
 * `strict-dynamic` is deliberately absent: it disables `'self'` for scripts, and
 * an uploaded bundle is a plain set of files whose own `<script src>` tags carry
 * no nonce. Everything else stays closed, so inline injection from a third party
 * is still refused — the owner's own scripts simply run.
 */
function cspForFrontend(secure: boolean, allowWasm = false): string {
  return [
    "default-src 'self'",
    allowWasm ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(secure ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

// Multilingual URL routing. Language prefixes select the content language;
// the related `force_lang` option remains stored with the URL settings.
//
// With the default configuration (`hide_default` on, directory URLs) the
// default language lives at the site root and every other language under its
// slug prefix: `/fa/read/hello`. The middleware resolves that prefix once per
// request, strips it before routing, and passes the chosen language to the app
// as a request header so pages filter content without re-parsing the URL.
//
// The prefix is matched against active language slugs returned by the app.
// Middleware cannot query PostgreSQL directly, so it reads the same public
// routing map through a fixed loopback origin, never through the request Host.

export const LANG_COOKIE = "rm_content_lang";
const ACCESS_CLIENT_COOKIE = "access_client";
const ACCESS_CLIENT_HEADER = "x-rm-access-client";

async function prepareClient(req: NextRequest, headers: Headers): Promise<{ token: string; signed: string }> {
    const existing = req.cookies.get(ACCESS_CLIENT_COOKIE)?.value || "";
    const token = await verifyClientToken(existing) || newClientToken();
    const signed = await signClientToken(token);
    headers.set(ACCESS_CLIENT_HEADER, signed);
    return { token, signed };
}

function isSecureContext(req: NextRequest): boolean {
  if (req.nextUrl.protocol === "https:") return true;
  const configured = process.env.PUBLIC_ORIGIN?.trim();
  if (configured) {
    try {
      return new URL(configured).protocol === "https:";
    } catch {
      return false;
    }
  }
  return process.env.NODE_ENV === "production";
}

function applyClientCookie(req: NextRequest, response: NextResponse, client: { token: string; signed: string }): NextResponse {
  response.headers.set(`x-middleware-request-${ACCESS_CLIENT_HEADER}`, client.signed);
  if (req.cookies.get(ACCESS_CLIENT_COOKIE)?.value !== client.signed) {
    response.cookies.set(ACCESS_CLIENT_COOKIE, client.signed, {
      httpOnly: true,
      sameSite: "lax",
      secure: isSecureContext(req),
      path: "/",
      maxAge: 400 * 86400,
    });
  }
  return response;
}

// Real top-level routes and files that must never be read as a language
// prefix, so a post whose slug happens to be "fa" stays reachable.
const RESERVED = new Set([
  "api", "auth", "studio", "login", "logout", "read", "topics", "labels",
  "creators", "search", "collection", "account", "basket", "purchase", "files",
  "journal", "shop", "sitemap.xml", "robots.txt", "favicon.ico", "uploads",
  "downloads", "frontends", "discovery-graph.json", "sitemap-news.xml",
  "sitemap-video.xml", "llms.txt", "schemamap.xml",
]);

function requestHeaders(req: NextRequest): Headers {
  const headers = new Headers(req.headers);
  headers.delete("x-rm-content-language");
  headers.delete("x-rm-path");
  headers.delete("x-rm-access-client");
  headers.delete("x-rm-internal");
  headers.delete("x-rm-discovery-proof");
  headers.delete("x-rm-rate-bucket");
  headers.delete("x-rm-rate-limit");
  headers.delete("x-rm-rate-remaining");
  return headers;
}

// Translated URL segments. The edge has no database, so the reverse map is
// fetched from a public endpoint and cached in module memory. A failed fetch
// simply means no rewriting — never a 500.
type SlugMap = Record<string, Record<string, string>>;
let slugMapCache: { at: number; data: SlugMap } | null = null;
const SLUG_MAP_TTL = 60_000;

function validSlugMap(value: unknown): SlugMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid slug map");
  const out: SlugMap = Object.create(null);
  for (const [lang, entries] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(lang) || !entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("Invalid slug map");
    const clean: Record<string, string> = Object.create(null);
    for (const [translated, canonical] of Object.entries(entries)) {
      if (typeof canonical !== "string" || !/^[a-z][a-z0-9-]*$/.test(canonical)) throw new Error("Invalid slug map");
      if (!translated || translated.length > 200 || /[\/\\?#\u0000-\u001f]/.test(translated)) throw new Error("Invalid slug map");
      clean[translated] = canonical;
    }
    out[lang] = clean;
  }
  return out;
}

async function getSlugMap(): Promise<SlugMap> {
  if (slugMapCache && Date.now() - slugMapCache.at < SLUG_MAP_TTL) return slugMapCache.data;
  try {
    const configured = process.env.RAYOMAND_INTERNAL_ORIGIN?.trim();
    const origin = configured || `http://127.0.0.1:${Number(process.env.PORT || 3000)}`;
    const res = await fetch(new URL("/api/public/slug-map", origin), {
      headers: { "x-rm-internal": "1" },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return slugMapCache?.data || {};
    const data = validSlugMap(await res.json());
    slugMapCache = { at: Date.now(), data };
    return data;
  } catch {
    return slugMapCache?.data || {};
  }
}

let routingMapCache: { at: number; data: DiscoveryRoutingMap } | null = null;
const ROUTING_MAP_TTL = 45_000;

function validRoutingMap(value: unknown): DiscoveryRoutingMap {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid routing map");
    const data = value as any;
    if (!Array.isArray(data.languages) || !Array.isArray(data.rules) || data.rules.length > 10000) throw new Error("Invalid routing map");
    let origin = "";
    if (data.origin) {
        try {
            const url = new URL(String(data.origin));
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error("Invalid origin");
            origin = url.origin;
        } catch { throw new Error("Invalid routing origin"); }
    } else if (data.enabled) {
        throw new Error("Missing routing origin");
    }
    return {
        version: Number(data.version) || 0,
        enabled: Boolean(data.enabled),
        origin,
        default_language: /^[a-z][a-z0-9-]{1,31}$/.test(data.default_language) ? data.default_language : "en",
        languages: data.languages.filter((lang: unknown) => typeof lang === "string" && /^[a-z][a-z0-9-]{1,31}$/.test(lang)).slice(0, 50),
        rules: data.rules.map((rule: any) => ({
            id: Number(rule.id) || 0, origin: String(rule.origin || "").slice(0, 2048),
            target: String(rule.target || "").slice(0, 2048), format: rule.format === "regex" ? "regex" : "exact",
            status_code: [301,302,307,410,451].includes(Number(rule.status_code)) ? Number(rule.status_code) : 301,
            query_policy: ["preserve","drop","append"].includes(rule.query_policy) ? rule.query_policy : "preserve",
            append_query: String(rule.append_query || "").slice(0, 1000), lang: String(rule.lang || "").slice(0, 10),
            priority: Number(rule.priority) || 0,
        })),
    };
}

async function getDiscoveryMap(): Promise<DiscoveryRoutingMap | null> {
    // The middleware sandbox can pin Date.now() in development, so a TTL-based
    // cache would never expire and newly saved redirects would be ignored until
    // the process restarts. In development fetch on every request; production
    // keeps the short TTL to avoid a query on each edge request.
    const cacheAllowed = process.env.NODE_ENV === "production";
    if (cacheAllowed && routingMapCache && Date.now() - routingMapCache.at < ROUTING_MAP_TTL) return routingMapCache.data;
    try {
        const configured = process.env.RAYOMAND_INTERNAL_ORIGIN?.trim();
        const internalOrigin = configured || `http://127.0.0.1:${Number(process.env.PORT || 3000)}`;
        const res = await fetch(new URL("/api/discovery/routing-map", internalOrigin), {
            headers: { "x-rm-internal": "1" }, cache: "no-store", signal: AbortSignal.timeout(2500),
        });
        if (!res.ok) return routingMapCache?.data || null;
        const data = validRoutingMap(await res.json());
        routingMapCache = { at: Date.now(), data };
        return data;
    } catch {
        return routingMapCache?.data || null;
    }
}

function internalOrigin(): string {
    return process.env.RAYOMAND_INTERNAL_ORIGIN?.trim() || `http://127.0.0.1:${Number(process.env.PORT || 3000)}`;
}

async function recordRedirectHit(event: NextFetchEvent, ruleId: number, path: string, referrer: string): Promise<void> {
    const body = JSON.stringify({ rule_id: ruleId, path, referrer });
    try {
        const proof = await signDiscoveryInternalBody(body);
        event.waitUntil(fetch(new URL("/api/discovery/redirect-hits", internalOrigin()), {
            method: "POST", headers: { "content-type": "application/json", "x-rm-internal": "1", "x-rm-discovery-proof": proof },
            body, cache: "no-store", signal: AbortSignal.timeout(1500),
        }).catch(() => undefined));
    } catch { /* hit accounting must never block a redirect */ }
}

// Rewrite a translated leading segment back to its canonical route word.
function canonicalizeFirstSegment(pathname: string, map: Record<string, string> | undefined): string {
  if (!map || !Object.keys(map).length) return pathname;
  const parts = pathname.split("/").filter(Boolean);
  if (!parts.length) return pathname;
  const decoded = safeDecode(parts[0]);
  const canonical = Object.hasOwn(map, decoded) ? map[decoded] : Object.hasOwn(map, parts[0]) ? map[parts[0]] : undefined;
  if (!canonical) return pathname;
  parts[0] = canonical;
  return "/" + parts.join("/");
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

export async function middleware(req: NextRequest, event: NextFetchEvent) {
  const { pathname, search } = req.nextUrl;

  // Priority 1 — one nonce per request. `strict-dynamic` then lets Next.js load
  // its own bootstrap and chunks without ever allowing `unsafe-inline`.
  const nonce = generateCspNonce();
  const isApi = pathname === "/api/" || pathname.startsWith("/api/");
  const isStaticAsset = pathname.startsWith("/_next/") || pathname.startsWith("/uploads/") || pathname.startsWith("/rayomand-");
  const secure = siteIsSecure(req);
  const csp = cspFor(nonce, isApi, pathname.startsWith("/studio"), secure);
  // Set when the response is produced by an installed front-end package, either
  // directly or through the rewrite below.
  let servingFrontend = pathname.startsWith("/frontends/");
  let servingWasmFrontend = false;
  const withCsp = (response: Response): Response => {
    if (!isStaticAsset && !servingFrontend) response.headers.set("Content-Security-Policy", csp);
    else if (servingFrontend) response.headers.set("Content-Security-Policy", cspForFrontend(secure, servingWasmFrontend));
    response.headers.set("x-nonce", nonce);
    // Defense-in-depth security headers on all HTML/app responses.
    for (const [key, value] of Object.entries(securityHeaders(secure))) {
      response.headers.set(key, value);
    }
    if (!isApi) return response;
    // Priority 9 — the reflected origin is only valid for this caller, so API
    // responses are never stored: a shared cache must not hand one origin's
    // Access-Control-Allow-Origin to another.
    response.headers.set("cache-control", "no-store");
    response.headers.set("Vary", "Origin");
    return applyCors(req, response);
  };

  // Priority 2 — CSRF. Every mutating request under /api/ must carry the
  // signed double-submit token, unless it is authenticated by bearer token
  // (MCP/mobile) or by the verified internal signed proof.
  const rateHeadersToSet: Record<string, string> = {};
  let verifiedInternalRedirectHit = false;
  if (pathname.startsWith("/api/")) {
    // Priority 9 — a preflight from an origin the operator never named is
    // refused before any handler runs.
    if (isPreflight(req)) return preflightResponse(req);

    verifiedInternalRedirectHit = pathname === "/api/discovery/redirect-hits"
      && await verifyDiscoveryInternalRequest(req);
    const blocked = await csrfGuard(req, { verifiedInternalProof: verifiedInternalRedirectHit });
    if (blocked) return withCsp(blocked);

    // Priority 4 — per-client quota, checked before any handler runs, so a
    // credential-stuffing burst never reaches the database.
    const { bucket: bucketName, identity } = getRateBucketAndIdentity(req);
    const isExempt = verifiedInternalRedirectHit;
    if (isExempt) {
      rateHeadersToSet["x-rm-rate-bucket"] = "exempt";
    } else {
      const decision = consumeRateToken(identity, bucketName);
      rateHeadersToSet["x-rm-rate-bucket"] = bucketName;
      if (!decision.allowed) {
        return withCsp(NextResponse.json(
          { error: "Too many requests. Please slow down.", code: 429 },
          {
            status: 429,
            headers: {
              "retry-after": String(decision.resetSeconds),
              "x-ratelimit-limit": String(decision.limit),
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + decision.resetSeconds),
            },
          },
        ));
      }
      rateHeadersToSet["x-rm-rate-limit"] = String(decision.limit);
      rateHeadersToSet["x-rm-rate-remaining"] = String(decision.remaining);
      rateHeadersToSet["x-ratelimit-reset"] = String(Math.ceil(Date.now() / 1000) + decision.resetSeconds);
    }
  }
  // An installed prebuilt front-end takes over the public site. This runs
  // before the language and discovery blocks so the site the visitor sees is
  // the owner's, not the built-in one.
  if (!isStaticAsset && !pathname.startsWith("/api/")) {
    const frontend = await activeFrontend(req);
    const target = frontendTarget(pathname, frontend);
    if (target) {
      const url = req.nextUrl.clone();
      url.pathname = target;
      servingFrontend = true;
      servingWasmFrontend = frontend.hasWasm === true;
      return withCsp(NextResponse.rewrite(url));
    }
    if (servingFrontend) {
      servingWasmFrontend = Boolean(
        frontend.slug
        && frontend.hasWasm === true
        && (pathname.split("/")[2] || "").toLowerCase() === frontend.slug,
      );
    }
  }
  if (pathname === "/sitemap.xml") {
    const url = req.nextUrl.clone();
    url.pathname = "/sitemap/0.xml";
    const response = NextResponse.rewrite(url);
    return withCsp(response);
  }

  // Download links must be started from the product page, not guessed.
  if (pathname.startsWith("/downloads/")) {
    const response = NextResponse.json({ error: "Start your download from the product page." }, { status: 403 });
    return withCsp(response);
  }

  const segments = pathname.split("/").filter(Boolean);
  const first = segments[0] || "";
  const lowerFirst = first.toLowerCase();
  const headers = requestHeaders(req);
  for (const [key, value] of Object.entries(rateHeadersToSet)) headers.set(key, value);
  if (verifiedInternalRedirectHit) {
    headers.set("x-rm-internal", "1");
    headers.set("x-rm-discovery-proof", (req.headers.get("x-rm-discovery-proof") || "").trim());
  }
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);

  let selectedLanguage = "";
  let stripped = pathname;
  let prefixedLanguage = false;
  if (first && !RESERVED.has(lowerFirst) && !lowerFirst.startsWith("_next") && !lowerFirst.startsWith("rayomand-")) {
    const slugMap = await getSlugMap();
    if (Object.hasOwn(slugMap, lowerFirst)) {
      selectedLanguage = lowerFirst;
      prefixedLanguage = true;
      const rest = "/" + segments.slice(1).join("/");
      stripped = canonicalizeFirstSegment(rest, slugMap[selectedLanguage]);
    }
    const routing = await getDiscoveryMap();
    if (routing?.enabled) {
      selectedLanguage ||= routing.default_language;
      const decision = resolveDiscoveryRedirect(stripped, search.replace(/^\?/, ""), selectedLanguage, routing, routing.origin);
      if (decision) {
        if (decision.rule_id) void recordRedirectHit(event, decision.rule_id, `${pathname}${search}`, req.headers.get("referer") || "");
        if (decision.status === 410 || decision.status === 451) {
          const title = decision.status === 410 ? "Content removed" : "Content unavailable";
          const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex,follow"><title>${title}</title></head><body><main><h1>${title}</h1><p>This address is no longer available.</p></main></body></html>`;
          const response = new NextResponse(html, { status: decision.status, headers: { "content-type": "text/html; charset=utf-8" } });
          return withCsp(response);
        }
        if (decision.location) {
          const response = NextResponse.redirect(decision.location, decision.status);
          return withCsp(response);
        }
      }
    }
  }

  if (prefixedLanguage && selectedLanguage) {
    const url = new URL(`${stripped}${search}`, req.url);
    headers.set("x-rm-content-language", selectedLanguage);
    headers.set("x-rm-path", stripped);
    const client = await prepareClient(req, headers);
    const response = NextResponse.rewrite(url, { request: { headers } });
    response.cookies.set(LANG_COOKIE, selectedLanguage, { path: "/", maxAge: 31536000, sameSite: "lax" });
    return withCsp(applyClientCookie(req, response, client));
  }

  // No active-language prefix: the default language applies. Do not let the
  // cookie or a spoofed request header override this.
  headers.set("x-rm-path", pathname);
  const client = await prepareClient(req, headers);
  const response = applyClientCookie(req, NextResponse.next({ request: { headers } }), client);
  return withCsp(response);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|uploads/|rayomand-).*)"],
};
