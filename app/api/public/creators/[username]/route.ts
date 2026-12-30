import { getUserByUsername } from "@/lib/users";
import { listPosts } from "@/lib/posts";
import { canEdit, currentUser } from "@/lib/auth";
import { getProtectedPostIds } from "@/lib/post-password";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/public/creators/{username} — safe author identity and published
// archive, described in FRONTEND-INTEGRATION.md.
//
// The projection is deliberately narrow: display identity and the posts that
// are actually published. Email, role, session and any other user field never
// leave this handler.
export async function GET(_req: Request, { params }: { params: { username: string } }) {
  const username = String(params.username || "").trim();
  if (!username) return Response.json({ error: "A username is required." }, { status: 400 });

  const user = await getUserByUsername(username);
  if (!user) return Response.json({ error: "Not found" }, { status: 404 });

  const page = 1;
  const perPage = 20;
  const viewer = await currentUser();
  const { items, total } = await listPosts({
    author: user.id,
    type: "post",
    status: "publish",
    page,
    perPage,
    viewer,
  });
  const protectedIds = !canEdit(viewer) && items.length > 0
    ? await getProtectedPostIds(items.map((post: any) => Number(post.id)))
    : new Set<number>();

  return Response.json({
    creator: {
      username: user.username,
      displayName: user.display_name,
      bio: user.bio || "",
    },
    posts: items.map((post: any) => ({
      slug: post.slug,
      title: post.title,
      excerpt: protectedIds.has(Number(post.id)) ? "" : post.excerpt,
      published_at: post.published_at,
    })),
    total,
    page,
    perPage,
  });
}