import { listPosts } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { getLocale } from "@/lib/i18n-server";
import { canEdit, currentUser } from "@/lib/auth";
import { getProtectedPostIds } from "@/lib/post-password";
import { serializePublicPostSummary } from "@/lib/public-post-serializer";

// Headless route 3: a read-only JSON API for a separate frontend. It exposes
// published content filtered for the current viewer, plus public theme tokens.
// Anonymous readers keep legacy access to unbundled and unconfigured content.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cors(): Record<string, string> {
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };
}

export async function OPTIONS() {
    return new Response(null, { status: 204, headers: cors() });
}

export async function GET(req: Request) {
    const url = new URL(req.url);
    const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
    const perPage = Math.min(50, Math.max(1, parseInt(url.searchParams.get("perPage") || "10", 10) || 10));
    const search = (url.searchParams.get("q") || "").trim();
    const category = parseInt(url.searchParams.get("category") || "", 10) || undefined;
    const tag = parseInt(url.searchParams.get("tag") || "", 10) || undefined;

    const settings = await getSettings();
    const { theme } = await resolveActiveTheme(settings.theme);
    const viewer = await currentUser();
    const { items, total } = await listPosts({
        type: "post", status: "publish", page, perPage, search: search || undefined, category, tag, viewer,
    });
    const protectedIds = !canEdit(viewer) && items.length > 0
        ? await getProtectedPostIds(items.map((p) => p.id))
        : new Set<number>();

    return Response.json({
        site: { title: settings.site_title, tagline: settings.tagline, locale: getLocale() },
        theme: { slug: theme.slug, tokens: theme.tokens, layout: theme.layout },
        page, perPage, total, totalPages: Math.max(1, Math.ceil(total / perPage)),
        posts: items.map((p) => (protectedIds.has(p.id)
            ? serializePublicPostSummary(p, viewer, { redactContent: true })
            : serializePublicPostSummary(p, viewer))),
    }, { headers: cors() });
}
