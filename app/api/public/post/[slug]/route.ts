import { getPostBySlug } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { getLocale } from "@/lib/i18n-server";
import { currentUser } from "@/lib/auth";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import { listLayouts } from "@/lib/modeling/layouts";
import { resolveBlockReferences } from "@/lib/block-references";
import { serializePublicPostDetail } from "@/lib/public-post-serializer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cors(): Record<string, string> {
    return { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Authorization" };
}

export async function OPTIONS() {
    return new Response(null, { status: 204, headers: cors() });
}

// Single-item headless read. Only published content is exposed; private and
// scheduled posts return 404 so the public API can't leak them.
export async function GET(_req: Request, { params }: { params: { slug: string } }) {
    const post = (await getPostBySlug(params.slug, "post")) || (await getPostBySlug(params.slug, "page"));
    if (!post || post.status !== "publish")
        return Response.json({ error: "Not found" }, { status: 404, headers: cors() });
    const user = await currentUser();
    const context = await getEntityAccessContext("posts", post.id);
    if (!context.row || !canViewEntity(user, context))
        return Response.json({ error: "Not found" }, { status: 404, headers: cors() });

    const settings = await getSettings();
    const { theme } = await resolveActiveTheme(settings.theme);
    const layouts = await listLayouts(post.lang);
    const resolvedLinks = await resolveBlockReferences(post.content, {
        post, viewer: user, currentLang: post.lang || getLocale(), layouts,
    });

    return Response.json({
        theme: { slug: theme.slug, tokens: theme.tokens },
        site: { title: settings.site_title, locale: getLocale() },
        post: serializePublicPostDetail(post, resolvedLinks, user),
    }, { headers: cors() });
}
