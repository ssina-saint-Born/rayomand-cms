import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { newClientToken, signClientToken, verifyClientToken } from "@/lib/access/client-token";
import { resolveDiscoveryRedirect, type DiscoveryRoutingMap } from "@/lib/discovery/redirects/resolve";
import { signDiscoveryInternalBody } from "@/lib/discovery/internal";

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

function applyClientCookie(req: NextRequest, response: NextResponse, client: { token: string; signed: string }): NextResponse {
    response.headers.set(`x-middleware-request-${ACCESS_CLIENT_HEADER}`, client.signed);
    if (req.cookies.get(ACCESS_CLIENT_COOKIE)?.value !== client.signed) {
        response.cookies.set(ACCESS_CLIENT_COOKIE, client.signed, {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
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

  if (pathname === "/sitemap.xml") {
    const url = req.nextUrl.clone();
    url.pathname = "/sitemap/0.xml";
    return NextResponse.rewrite(url);
  }

  // Download links must be started from the product page, not guessed.
  if (pathname.startsWith("/downloads/")) {
    return NextResponse.json({ error: "Start your download from the product page." }, { status: 403 });
  }

  const segments = pathname.split("/").filter(Boolean);
  const first = segments[0] || "";
  const lowerFirst = first.toLowerCase();
  const headers = requestHeaders(req);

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
          return new NextResponse(html, { status: decision.status, headers: { "content-type": "text/html; charset=utf-8" } });
        }
        if (decision.location) return NextResponse.redirect(decision.location, decision.status);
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
    return applyClientCookie(req, response, client);
  }

  // No active-language prefix: the default language applies. Do not let the
  // cookie or a spoofed request header override this.
  headers.set("x-rm-path", pathname);
  const client = await prepareClient(req, headers);
  return applyClientCookie(req, NextResponse.next({ request: { headers } }), client);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|uploads/|rayomand-).*)"],
};
