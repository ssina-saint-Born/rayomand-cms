import { getPostBySlug } from "@/lib/posts";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { currentUser } from "@/lib/auth";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import { redactRelatedEntityRows } from "@/lib/structured-blocks";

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

  const other = await getPostBySlug(slug, type === "post" ? "page" : "post");
  if (other && other.status === "publish")
    return Response.json(
      { error: "Ambiguous slug", message: `"${slug}" exists as both a ${type} and a ${other.type}. Pass the type you want.` },
      { status: 409 },
    );

  const user = await currentUser();
  const context = await getEntityAccessContext("posts", post.id);
  if (!context.row || !canViewEntity(user, context))
    return Response.json({ error: "Not found" }, { status: 404 });

  const settings = await getSettings();
  const { theme } = await resolveActiveTheme(settings.theme);
  return Response.json({
    theme: { slug: theme.slug, tokens: theme.tokens },
    site: { title: settings.site_title },
    post: {
      id: post.id,
      type: post.type,
      slug: post.slug,
      title: post.title,
      excerpt: post.excerpt,
      blocks: redactRelatedEntityRows(post.content),
      html: null,
      published_at: post.published_at,
      updated_at: post.updated_at,
      author: post.author ? { name: post.author.display_name, username: post.author.username, bio: post.author.bio } : null,
      categories: (post.categories || []).map((c: any) => ({ slug: c.slug, name: c.name })),
      tags: (post.tags || []).map((t: any) => ({ slug: t.slug, name: t.name })),
      featured_image: post.featured_media?.url || null,
    },
  });
}