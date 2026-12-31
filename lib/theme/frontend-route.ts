/**
 * Routes the public site onto an installed prebuilt front-end.
 *
 * When the owner picks a front-end package, every public path is rewritten
 * into that package's folder. The edge has no database, so the active slug is
 * read from a small public endpoint through the same loopback origin the
 * slug-map uses, and cached briefly in module memory.
 *
 * Two rules keep this predictable without a filesystem check at the edge:
 *   - a path with a file extension is treated as an asset and mapped exactly;
 *   - any other path is treated as a route, so it falls back to the package's
 *     index.html and the front-end's own client-side router takes over.
 */

const FRONTEND_PREFIX = "/frontends";

/**
 * Single source of truth for static front-end asset extensions and their MIME
 * types. Kept Edge-safe (no imports) so both the edge router and the Node file
 * route read the same map and can never drift out of parity.
 */
export const FRONTEND_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
};

const STATIC_EXTENSIONS = new Set(Object.keys(FRONTEND_CONTENT_TYPES));

/**
 * Short enough that switching a front-end is visible on the next page load,
 * long enough that a burst of requests does not hit the endpoint each time.
 */
const TTL_MS = 2_000;

type ActiveFrontend = { slug: string; entry: string | null; hasWasm?: boolean };
let cache: { at: number; data: ActiveFrontend } | null = null;

function validSlug(value: unknown): string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{1,63}$/.test(value) ? value : "";
}

/** The installed front-end that should serve the public site. */
export async function activeFrontend(req: Request): Promise<ActiveFrontend> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  try {
    const configured = process.env.RAYOMAND_INTERNAL_ORIGIN?.trim();
    const origin = configured || `http://127.0.0.1:${Number(process.env.PORT || 3000)}`;
    const res = await fetch(new URL("/api/public/frontend", origin), { cache: "no-store", signal: AbortSignal.timeout(2500) });
    if (!res.ok) return cache?.data || { slug: "", entry: null, hasWasm: false };
    const body = await res.json();
    const data: ActiveFrontend = {
      slug: validSlug((body as any)?.slug),
      entry: typeof (body as any)?.entry === "string" ? (body as any).entry : null,
      hasWasm: (body as any)?.hasWasm === true,
    };
    cache = { at: Date.now(), data };
    return data;
  } catch {
    return cache?.data || { slug: "", entry: null, hasWasm: false };
  }
}

/** Clears the module cache, used by tests that flip the setting directly. */
export function resetFrontendRouteCache(): void {
  cache = null;
}

/**
 * Paths the CMS must keep answering for itself. Everything else below the
 * first segment is public content, which is the front-end's job.
 *
 * This is deliberately NOT the language-routing RESERVED list: public routes
 * such as `/read` and `/shop` belong to the front-end once one is installed.
 * What has to stay behind is the admin surface, the CMS's own auth, the
 * machine endpoints, and the SEO files crawlers expect from this origin.
 */
const CMS_ONLY_SEGMENTS = new Set([
  "api", "studio", "auth", "login", "logout",
  "uploads", "downloads", "frontends", "files-access", "files-ready",
  "discovery-graph.json", "sitemap.xml", "sitemap-news.xml", "sitemap-video.xml",
  "robots.txt", "llms.txt", "schemamap.xml", "favicon.ico",
]);

function isReserved(pathname: string): boolean {
  const first = pathname.split("/")[1]?.toLowerCase() || "";
  return CMS_ONLY_SEGMENTS.has(first) || first.startsWith("_next") || first.startsWith("rayomand-");
}

export function hasFileExtension(pathname: string): boolean {
  const last = pathname.split("/").pop() || "";
  const dot = last.lastIndexOf(".");
  return dot > 0 && STATIC_EXTENSIONS.has(last.slice(dot).toLowerCase());
}

/**
 * The path inside the front-end package that should answer this request, or
 * null when the built-in public site should serve.
 */
export function frontendTarget(pathname: string, frontend: ActiveFrontend): string | null {
  if (!frontend.slug || isReserved(pathname)) return null;
  const clean = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (hasFileExtension(pathname)) {
    return `${FRONTEND_PREFIX}/${frontend.slug}/${clean}`;
  }
  const entry = frontend.entry || "index.html";
  if (!clean) return `${FRONTEND_PREFIX}/${frontend.slug}/${entry}`;
  // A route may also be a real page with an explicit .html; the front-end's
  // entry is the last resort so client-side routing still resolves.
  if (frontend.entry && clean === frontend.entry) return `${FRONTEND_PREFIX}/${frontend.slug}/${entry}`;
  return `${FRONTEND_PREFIX}/${frontend.slug}/${entry}`;
}