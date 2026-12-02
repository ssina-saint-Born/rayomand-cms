import { ok, fail, readBody } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { groupCan } from "@/lib/assembly/permissions";
import { ensureProfile, getProfile, listProfiles, publicProfile, updateProfile, rebuildMemberStats, listGroups, saveGroup, deleteGroup, listAccesses } from "@/lib/assembly/members";
import { toggleFollow, listBookmarks } from "@/lib/assembly/engagement";
import { listActivity, unreadCount, markActivityRead, deleteActivity } from "@/lib/assembly/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { viewer, user } = await assemblyViewer();
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "list";
  if (view === "groups") return ok({ groups: await listGroups(), accesses: await listAccesses() });
  if (view === "me") {
    if (!user) return fail("Unauthorized", 401);
    return ok({
      profile: await ensureProfile(user.id),
      bookmarks: await listBookmarks(user.id, viewer),
      activity: await listActivity({ userId: user.id, limit: 50, viewer }),
      unread: await unreadCount(user.id),
    });
  }
  if (view === "profile") {
    const profile = await getProfile(Number(url.searchParams.get("userId")));
    if (!profile) return fail("Profile not found", 404);
    const canManage = await groupCan(viewer, "manage_members");
    if (profile.status !== "active" && (!user || (user.id !== profile.user_id && !canManage))) return fail("Profile not found", 404);
    return ok(user && (user.id === profile.user_id || canManage) ? profile : publicProfile(profile));
  }
  if (view === "bookmarks") {
    if (!user) return fail("Unauthorized", 401);
    return ok(await listBookmarks(user.id, viewer));
  }
  if (view === "manage-members") {
    if (!(await groupCan(viewer, "manage_members"))) return fail("Forbidden", 403);
    return ok(await listProfiles({
      search: url.searchParams.get("q") || undefined,
      groupId: Number(url.searchParams.get("groupId")) || undefined,
      status: url.searchParams.get("status") || undefined,
      limit: 200,
      includeSensitive: true,
    }));
  }
  const profiles = await listProfiles({
    search: url.searchParams.get("q") || undefined,
    groupId: Number(url.searchParams.get("groupId")) || undefined,
    limit: 100,
    offset: Number(url.searchParams.get("offset")) || undefined,
  });
  return ok({ ...profiles, items: profiles.items.map(publicProfile) });
}

export async function POST(req: Request) {
  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  const body = await readBody(req);
  const action = String(body.action || "update-profile");
  if (action === "update-profile") {
    const targetId = Number(body.userId || user.id);
    const canManage = await groupCan(viewer, "manage_members");
    if (targetId !== user.id && !canManage) return fail("Forbidden", 403);
    await updateProfile(targetId, body.profile || body, viewer);
    const profile = await getProfile(targetId);
    return ok(targetId === user.id || canManage ? profile : publicProfile(profile));
  }
  if (action === "follow") return ok(await toggleFollow(user.id, Number(body.userId)));
  if (action === "activity-read") {
    await markActivityRead(user.id, Array.isArray(body.ids) ? body.ids.map(Number) : undefined);
    return ok({ read: true });
  }
  if (action === "activity-delete") {
    await deleteActivity(user.id, Number(body.id));
    return ok({ deleted: true });
  }
  if (action === "rebuild-stats") {
    if (!(await groupCan(viewer, "manage_members"))) return fail("Forbidden", 403);
    await rebuildMemberStats(Number(body.userId));
    return ok({ rebuilt: true });
  }
  if (action === "save-group") {
    if (!(await groupCan(viewer, "manage_groups"))) return fail("Forbidden", 403);
    return ok(await saveGroup(body.id ? Number(body.id) : null, body.group || body));
  }
  if (action === "delete-group") {
    if (!(await groupCan(viewer, "manage_groups"))) return fail("Forbidden", 403);
    await deleteGroup(Number(body.id), Number(body.mergeInto || 3));
    return ok({ deleted: true });
  }
  return fail("Unknown action", 400);
}
