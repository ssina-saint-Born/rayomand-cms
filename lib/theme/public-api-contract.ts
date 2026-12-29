// Public API contract registry for Rayomand CMS.
//
// This module is the single source of truth for the shapes served by the
// `/api/public/*` routes, derived from the actual route handlers under
// `app/api/public/**/` (read 2026-12-28). It exists so that:
//
//   - `lib/theme/auto-package.ts` can scan an uploaded frontend for
//     contract mismatches without touching any route, schema or core CMS code;
//   - the admin UI (`components/admin/ThemesManager.tsx`) can hand copy-ready
//     AI prompts to non-technical users; and
//   - `FRONTEND-INTEGRATION.md` documents the cheat sheet.
//
// The module deliberately has ZERO imports (no node:* / npm packages) so it
// can also be bundled into client-side ("use client") components.
//
// IMPORTANT: the JSON below is the PUBLIC wire shape. Internal CMS/DB/editor
// types (see FRONTEND-INTEGRATION.md §5.2) differ — e.g. the internal
// `Post.featured_media` object becomes the `featured_image` string on public
// post responses. Frontends MUST consume the exact shapes below.

/** One verified public endpoint: a path pattern plus its documented params. */
export interface PublicApiEndpoint {
    /** Route pattern with `{param}` wildcards, e.g. `/api/public/post/{slug}`. */
    path: string;
    /** Primary HTTP method the route handler implements. */
    method: "GET" | "POST";
    /** Query (`?foo=bar`) or path parameters the caller may pass. */
    params: string[];
    /** Human-readable contract one-liner for docs/prompts. */
    summary: string;
}

/**
 * Registry of every route under `app/api/public/**` as verified from source
 * code. Keep this in sync with that directory — it drives the scanner, the
 * admin UI warnings and the AI prompts.
 */
export const PUBLIC_API_ENDPOINTS: readonly PublicApiEndpoint[] = [
    {
        path: "/api/public/posts",
        method: "GET",
        params: ["page", "perPage", "q", "category", "tag"],
        summary: "Published post list. Returns site/theme metadata plus posts[], page, perPage, total, totalPages.",
    },
    {
        path: "/api/public/post/{slug}",
        method: "GET",
        params: ["slug"],
        summary: "Single published post or page by slug. Returns post{} with native blocks; html is null.",
    },
    {
        path: "/api/public/content",
        method: "GET",
        params: ["slug", "type"],
        summary: "Exact type/slug resolver (type=post|page, default post). 409 on ambiguous slugs; published only.",
    },
    {
        path: "/api/public/categories",
        method: "GET",
        params: [],
        summary: "Site/theme metadata plus categories[] and tags[] with id/slug/name/description/count.",
    },
    {
        path: "/api/public/site",
        method: "GET",
        params: [],
        summary: "Safe site bootstrap: site{} (camelCase keys), theme, primaryMenu, storefront; no secrets.",
    },
    {
        path: "/api/public/slug-map",
        method: "GET",
        params: [],
        summary: "Language-keyed translated-to-canonical structural URL segments; middleware-facing.",
    },
    {
        path: "/api/public/contact",
        method: "POST",
        params: ["name", "email", "subject", "message", "website? (honeypot)"],
        summary: "Contact form with honeypot. Success 202 {sent,id}; errors {error,message_key,code}.",
    },
    {
        path: "/api/public/creators/{username}",
        method: "GET",
        params: ["username"],
        summary: "Safe creator profile + first 20 published posts. Only username/displayName/bio are exposed.",
    },
    {
        path: "/api/public/frontend",
        method: "GET",
        params: [],
        summary: "{slug, entry} of the active uploaded front-end (\"\" / null when none); middleware-facing.",
    },
    {
        path: "/api/public/profile-fields",
        method: "GET",
        params: ["audience"],
        summary: "{fields} configured in Rayomand Login profile fields; audience=register|dashboard (default register).",
    },
];

/** Machine-readable path segments of a `{param}`-style pattern. */
type EndpointPattern = readonly string[];

function patternSegments(pathPattern: string): EndpointPattern {
    const segs = pathPattern.split("/").filter(Boolean);
    // Registry patterns all start with api/public; drop the prefix so patterns
    // compare against the route part only.
    if (segs.length >= 2 && segs[0] === "api" && segs[1] === "public")
        segs.splice(0, 2);
    return segs;
}

function isParamSegment(segment: string): boolean {
    return segment.startsWith("{") && segment.endsWith("}");
}

/**
 * True when a URL path already split into segments (e.g. `["post", "hello"]`,
 * with or without an optional leading `api`/`public` prefix) matches one of
 * the registered patterns. Param segments match anything; template-literal
 * expressions (`${slug}`) are treated as param values.
 */
export function matchesPublicApiPath(segments: readonly string[]): boolean {
    const route = segments.length >= 2 && segments[0] === "api" && segments[1] === "public"
        ? segments.slice(2)
        : segments;
    for (const ep of PUBLIC_API_ENDPOINTS) {
        const pattern = patternSegments(ep.path);
        if (pattern.length !== route.length)
            continue;
        let ok = true;
        for (let i = 0; i < pattern.length; i++) {
            const p = pattern[i];
            const s = route[i];
            // Pattern params ({slug}) match any value; template-literal values
            // (${slug}) are unknown at scan time and match anything too.
            const pParam = isParamSegment(p);
            const sVar = isParamSegment(s) || /^\$\{[^}]*\}$/.test(s);
            if (!pParam && !sVar && p !== s) { ok = false; break; }
        }
        if (ok)
            return true;
    }
    return false;
}

/** Comma-separated list of real endpoint patterns, for fix instructions. */
export function publicApiPathsSummary(): string {
    return PUBLIC_API_ENDPOINTS.map((ep) => ep.path).join(", ");
}

/** Common wiring-level `ContractWarning` severity. Warnings never block installs. */
export interface ContractWarning {
    id: string;
    severity: "warning";
    summary: string;
    file?: string;
    line?: number;
    fixInstruction: string;
}

/** Kind of contract mistake a scanner rule detects. */
export type ContractMismatchKind = "wrong-path" | "wrong-field" | "wrong-assumption";

/**
 * Rules for the common AI mistakes made when generating a frontend against
 * the Rayomand public API. `match` is applied per source line; rules with
 * kind `"wrong-path"` are special: the scanner extracts every `/api/public/*`
 * reference and checks it against PUBLIC_API_ENDPOINTS instead.
 */
export interface ContractMismatchRule {
    id: string;
    kind: ContractMismatchKind;
    /** True when this mistake is common enough to mention in the starter prompt. */
    common: boolean;
    /** Per-line regex; the first match per line produces one warning. */
    match: RegExp;
    summary: string;
    fixInstruction: string;
}

export const CONTRACT_MISMATCH_RULES: readonly ContractMismatchRule[] = [
    {
        id: "unknown-endpoint",
        kind: "wrong-path",
        common: true,
        match: /\/api\/public\/[A-Za-z0-9_${}./-]+/g,
        summary: "References a /api/public/* path that does not exist.",
        fixInstruction: (
            "Change the request URL to a real Rayomand public endpoint: "
            + publicApiPathsSummary()
            + ". /api/public/post/{slug} and /api/public/content?slug=… differ: the former "
            + "guesses post|page from the slug, the latter requires the type explicitly."
        ),
    },
    {
        id: "featured-media-object",
        kind: "wrong-field",
        common: true,
        match: /\bfeatured_media\b/,
        summary: "Uses the internal `featured_media` field, which public post responses never contain.",
        fixInstruction: (
            "Read `featured_image` instead — it is already a plain relative URL string like "
            + '"/uploads/photo.jpg"' + " (or null), not an object. Render it directly "
            + "on <img src>, prefixing your site origin, and show a placeholder when null."
        ),
    },
    {
        id: "featured-image-camel",
        kind: "wrong-field",
        common: true,
        match: /\bfeaturedImage\b/,
        summary: "Uses `featuredImage`; public post responses use snake_case.",
        fixInstruction: "Rename to the exact key `featured_image`.",
    },
    {
        id: "published-at-camel",
        kind: "wrong-field",
        common: true,
        match: /\bpublishedAt\b/,
        summary: "Uses `publishedAt`; public responses use snake_case.",
        fixInstruction: "Rename to the exact key `published_at`.",
    },
    {
        id: "updated-at-camel",
        kind: "wrong-field",
        common: true,
        match: /\bupdatedAt\b/,
        summary: "Uses `updatedAt`; public responses use snake_case.",
        fixInstruction: "Rename to the exact key `updated_at`.",
    },
    {
        id: "featured-image-object-access",
        kind: "wrong-field",
        common: false,
        match: /\bfeatured_image\s*\.\s*(?:url|src|id|path|link)\b/,
        summary: "Treats `featured_image` as an object (`.url` / `.src` / `.id`…), but it is a string|null.",
        fixInstruction: "Use the string directly: `<img src={post.featured_image}>` (it is relative, prefix your origin); guard for null.",
    },
    {
        id: "html-content-assumption",
        kind: "wrong-assumption",
        common: true,
        match: /\bpost\.html\b|\bdata\.post\.html\b/,
        summary: "Renders `post.html`, but `html` is currently always null on /api/public/post/{slug} and /api/public/content.",
        fixInstruction: "Render the `blocks` array (the canonical content), or plain `title`/`excerpt`; do not rely on `html` yet.",
    },
];

/**
 * Copy-ready prompt an operator can paste into Google AI Studio, Lovable or
 * Bolt to generate a Rayomand-compatible frontend that uploads cleanly.
 * Pure string — safe to build in a browser and copy to the clipboard.
 */
export function buildAiStarterPrompt(): string {
    return [
        "Build a fast, mobile-friendly marketing website (blog articles + pages) as a React + Vite single-page application.",
        "This prompt is written to be pasted into Google AI Studio, Lovable or Bolt; deliver the ZIP they ask you for at the end.",
        "",
        "",
        "CONTENT SOURCE — do not invent routes, data fields or a fake CMS. The site is served by a Rayomand CMS. Fetch ONLY these real public endpoints (all are read-only JSON):",
        ...PUBLIC_API_ENDPOINTS.map((ep) => `- ${ep.method} \`${ep.path}\`${ep.params.length ? ` (params: ${ep.params.join(", ")})` : ""}`),
        "",
        "STRICT JSON SHAPE RULES (the CMS does not return camelCase or nested media objects):",
        "- LIST /api/public/posts → data.posts[] items have EXACT keys: id, slug, title, excerpt, url (equals \"/read/<slug>\"), published_at, updated_at, author {name, username}|null, categories [{slug,name}], tags [{slug,name}], featured_image. On LIST, excerpt falls back to plaintext from blocks (max 240 chars) when the authored excerpt is empty.",
        '- featured_image is a RELATIVE URL STRING like "/uploads/photo.jpg" or null — never an object. Prefix it with your site origin (e.g. new URL(featured_image, window.location.origin)). Render featured_image on BOTH the article card images AND the article detail page, with a placeholder when null.',
        "- DETAIL /api/public/post/{slug} (fallback /api/public/content?slug=…&type=post|page) → data.post{} with id, type, slug, title, excerpt (authored excerpt unchanged on DETAIL — no plaintext fallback), blocks (render these blocks for the body), resolved_links (an object map keyed by block id: Record<blockId, Array<{ title, url } | null>> — never an array), html (currently null — do not rely on it), published_at, updated_at, author {name,username,bio}|null, categories, tags, featured_image (same rule: string on cards and detail).",
        '- /api/public/categories → data.categories[] {id,slug,name,description,count} and data.tags[] for filter chips.',
        '- /api/public/site → data.site{} boot config. NOTE: these site keys are the ONLY camelCase ones: postsPerPage, homeMode, homePageId, registrationEnabled, publicIndexing, privacyPageId, iconUrl. title and tagline are plain strings.',
        '- /api/public/creators/{username} → data.creator{} {username, displayName (camelCase), bio} and data.posts[].',
        '- Optional: POST /api/public/contact with {name,email,subject,message} (add a hidden honeypot field “website” left empty) → 202 {sent,id}; /api/public/profile-fields?audience=register for the signup form fields.',
        "",
        "NAVIGATION/MULTILINGUAL",
        "- The CMS origin is where this app is uploaded, so call endpoints same-origin (or prefix with the given CMS origin URL). Author link example: /api/public/creators/<username>.",
        "",
        "DELIVERABLE: production build with `vite build` into dist/ containing an index.html at its root, plus the full source tree (package.json with scripts.build, src/, index.html, vite config). Then ZIP the whole project folder (source at the root of the zip, package.json and index.html at top level). Deliver the ZIP. Do not include node_modules in the zip.",
    ].join("\n");
}

/**
 * Copy-ready prompt that instructs an AI builder to repair the exact contract
 * warnings reported by the upload scanner against the existing frontend
 * source. Pure string — safe to build in a browser and copy to the clipboard.
 */
export function buildAiFixPrompt(warnings: ContractWarning[]): string {
    const list = warnings.map((w) => `- [${w.id}]${w.file ? ` in ${w.file}${w.line ? ` near line ${w.line}` : ""}` : ""}: ${w.summary} Fix: ${w.fixInstruction}`).join("\n");
    return [
        "You are repairing a React/Vite website that consumes the Rayomand CMS public JSON API (`/api/public/*`). I ran the CMS upload scanner and it reported ONLY the contract warnings below.",
        "",
        `Fix EVERY warning in the frontend source:\n${list}`,
        "",
        "Rules while fixing:",
        "- Change only what each warning requires (field names, endpoint URLs, image handling). Do NOT touch the visual design, colors, typography, layout or working routes.",
        "- Keep the build green: `npm run build` → `dist/index.html`. The CMS installs the ZIP after a successful `npm install && npm run build`.",
        "- Remember the wire shape: `featured_image` is a relative string URL (prefix with origin, render on cards AND article pages, placeholder when null); dates are `published_at` / `updated_at`; there is no `featured_media` object and `post.html` is currently null (render `blocks`).",
        "- After fixing, re-ZIP the project with package.json + index.html at the top level and deliver the new ZIP.",
    ].join("\n");
}
