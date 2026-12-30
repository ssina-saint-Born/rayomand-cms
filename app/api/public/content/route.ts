import { getPostBySlug } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { canEdit, currentUser } from "@/lib/auth";
import { getContentPasswordState } from "@/lib/post-password";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import { listLayouts } from "@/lib/modeling/layouts";
import { resolveBlockReferences } from "@/lib/block-references";
import { getLocale } from "@/lib/i18n-server";
import { serializePublicPostDetail } from "@/lib/public-post-serializer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/public/content?slug={slug}&type={post-or-page}
//
// Exact type/slug resolver described in FRONTEND-INTEGRATION.md. Unlike
// /api/public/post/{slug}, which guesses the type from the slug, this route
// takes the type from the caller and says so explicitly: a slug that exists as
// a page but not a post is a 404, not a redirect. Only published content is
// exposed, and a slug that matches both types is reported rather than silently
// resolved.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = String(url.searchParams.get("slug") || "").trim();
  const type = String(url.searchParams.get("type") || "post").toLowerCase();

  if (!slug) return Response.json({ error: "A slug is required." }, { status: 400 });
  if (type !== "post" && type !== "page")
    return Response.json({ error: "type must be post or page." }, { status: 400 });

  const post = await getPostBySlug(slug, type);
  if (!post || post.status !== "publish")
    return Response.json({ error: "Not found" }, { status: 404 });

  const user = await currentUser();
  const context = await getEntityAccessContext("posts", post.id);
  if (!context.row || !canViewEntity(user, context))
    return Response.json({ error: "Not found" }, { status: 404 });

  const other = await getPostBySlug(slug, type === "post" ? "page" : "post");
  if (other && other.status === "publish") {
    const otherContext = await getEntityAccessContext("posts", other.id);
    if (otherContext.row && canViewEntity(user, otherContext))
      return Response.json(
        { error: "Ambiguous slug", message: `"${slug}" exists as both a ${type} and a ${other.type}. Pass the type you want.` },
        { status: 409 },
      );
  }

  const passwordState = await getContentPasswordState(post.id, req);
  if (passwordState.protected && !passwordState.unlocked && !canEdit(user))
    return Response.json(
      { error: "This content is password-protected.", message_key: "This content is password-protected.", code: "password_required", password_protected: true, post_id: post.id },
      { status: 403, headers: { "cache-control": "no-store" } },
    );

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
  });
}