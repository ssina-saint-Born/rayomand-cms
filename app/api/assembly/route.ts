import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { listForums, createForum, updateForum, deleteForum, mergeForums } from "@/lib/assembly/forums";
import { listTopics } from "@/lib/assembly/topics";
import { listProfiles, publicProfile, listAccesses, listGroups } from "@/lib/assembly/members";
import { listActivity, unreadCount, markActivityRead, deleteActivity, listEmailQueue, emailQueueStats, queueEmail, flushEmailQueue } from "@/lib/assembly/activity";
import { getAssemblySettings, saveAssemblySettings } from "@/lib/assembly/settings";
import { listTags } from "@/lib/assembly/search";
import { assemblySitemap, assemblySitemapIndex, assemblyFeed } from "@/lib/assembly/sitemap";
import { viewerFromUser, groupCan } from "@/lib/assembly/permissions";
import { accessibleForumIds, moderatableForumIds } from "@/lib/assembly/access";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await currentUser();
  const viewer = viewerFromUser(user);
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "overview";
  if (view === "forums") return ok(await listForums({ includeInactive: !!(user && await groupCan(viewer, "manage_forums")), viewer }));
  if (view === "topics") {
    const forumId = Number(url.searchParams.get("forumId")) || undefined;
    const search = url.searchParams.get("q") || undefined;
    const canModerate = await groupCan(viewer, "moderate_content");
    const forumIds = canModerate ? await moderatableForumIds(viewer) : await accessibleForumIds(viewer);
    const result = await listTopics({ forumId, forumIds, search, includePrivate: canModerate, limit: 100 });
    if (forumId && !forumIds.includes(forumId)) return fail("Forbidden", 403);
    return ok({ ...result, items: result.items.map(publicTopic) });
  }
  if (view === "members") {
    const profiles = await listProfiles({ limit: 100, search: url.searchParams.get("q") || undefined });
    return ok({ ...profiles, items: profiles.items.map(publicProfile) });
  }
  if (view === "tags") return ok(await listTags());
  if (view === "activity") {
    if (!user) return ok([]);
    return ok(await listActivity({ userId: user.id, limit: 100, viewer }));
  }
  if (view === "email") {
    if (!(await groupCan(viewer, "manage_settings"))) return fail("Forbidden", 403);
    return ok({ stats: await emailQueueStats(), items: await listEmailQueue(url.searchParams.get("status") || "pending") });
  }
  if (view === "moderation") {
    if (!(await groupCan(viewer, "moderate_content"))) return fail("Forbidden", 403);
    const status = ["pending", "spam"].includes(String(url.searchParams.get("status"))) ? String(url.searchParams.get("status")) : "pending";
    const forumIds = await moderatableForumIds(viewer);
    const topics = await listTopics({ status, forumIds, includePrivate: true, limit: 100 });
    const posts = await getDb().many(
      `SELECT p.*,t.title AS topic_title,t.slug AS topic_slug FROM ry_assembly_posts p
       JOIN ry_assembly_topics t ON t.id=p.topic_id
       WHERE p.status=$1 AND p.is_first_post=0 AND t.forum_id=ANY($2::int[]) ORDER BY p.created_at DESC LIMIT 100`, status, forumIds,
    );
    return ok({ topics: topics.items.map(publicTopic), posts: posts.map(publicPost) });
  }
  if (view === "sitemap") return new Response(await assemblySitemap((url.searchParams.get("type") || "forums") as any), { headers: { "content-type": "application/xml" } });
  if (view === "sitemap-index") return new Response(await assemblySitemapIndex(), { headers: { "content-type": "application/xml" } });
  if (view === "feed") return new Response(await assemblyFeed(Number(url.searchParams.get("forumId")) || undefined), { headers: { "content-type": "application/rss+xml" } });
  const canManage = await groupCan(viewer, "manage_settings");
  const recent = await listTopics({ forumIds: await accessibleForumIds(viewer), limit: 10, includePrivate: false });
  const members = await listProfiles({ limit: 10 });
  return ok({
    enabled: (await getAssemblySettings()).enabled,
    forums: await listForums({ includeInactive: canManage, viewer }),
    recent: recent.items.map(publicTopic),
    recentTotal: recent.total,
    members: members.items.map(publicProfile),
    memberTotal: members.total,
    tags: await listTags().then((rows) => rows.slice(0, 20)),
    unread: user ? await unreadCount(user.id) : 0,
    accesses: await listAccesses(),
    groups: canManage ? await listGroups() : [],
    settings: canManage ? await getAssemblySettings() : null,
    email: canManage ? await emailQueueStats() : null,
  });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return fail("Unauthorized", 401);
  const viewer = viewerFromUser(user);
  const body = await readBody(req);
  const action = String(body.action || "create-forum");
  if (action === "create-forum" || action === "update-forum" || action === "delete-forum" || action === "merge-forums") {
    if (!(await groupCan(viewer, "manage_forums"))) return fail("Forbidden", 403);
    if (action === "create-forum") return ok(await createForum(body), 201);
    if (action === "update-forum") return ok(await updateForum(Number(body.id), body));
    if (action === "delete-forum") { await deleteForum(Number(body.id)); return ok({ deleted: true }); }
    await mergeForums(Number(body.sourceId), Number(body.targetId));
    return ok({ merged: true });
  }
  if (action === "settings") {
    if (!(await groupCan(viewer, "manage_settings"))) return fail("Forbidden", 403);
    return ok(await saveAssemblySettings(body.settings || body));
  }
  if (action === "queue-email") {
    if (!(await groupCan(viewer, "manage_settings"))) return fail("Forbidden", 403);
    const to = String(body.to || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return fail("Invalid email", 400);
    await queueEmail(to, String(body.subject || "").trim().slice(0, 250), String(body.body || "").trim());
    return ok({ queued: true });
  }
  if (action === "flush-email") {
    if (!(await groupCan(viewer, "manage_settings"))) return fail("Forbidden", 403);
    return ok(await flushEmailQueue(Math.max(1, Math.min(100, Number(body.limit) || 20))));
  }
  if (action === "retry-email") {
    if (!(await groupCan(viewer, "manage_settings"))) return fail("Forbidden", 403);
    await getDb().execute("UPDATE ry_assembly_email_queue SET status='pending',error='' WHERE id=$1 AND status='failed'", Number(body.id));
    return ok({ queued: true });
  }
  return fail("Unknown action", 400);
}

function publicTopic(topic: any): any {
  if (!topic) return null;
  const { guest_email, ...safe } = topic;
  const tags = typeof safe.tags === "string" ? JSON.parse(safe.tags || "[]") : safe.tags || [];
  return { ...safe, tags };
}

function publicPost(post: any): any {
  if (!post) return null;
  const { guest_email, ...safe } = post;
  return safe;
}
