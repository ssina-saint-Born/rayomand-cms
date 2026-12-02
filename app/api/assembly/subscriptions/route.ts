import { fail, ok, readBody } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { getForum } from "@/lib/assembly/forums";
import { forumCan, groupCan, viewerFromUser } from "@/lib/assembly/permissions";
import { getTopic } from "@/lib/assembly/topics";
import { getDb, withTransaction } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const confirmKey = url.searchParams.get("confirm_key");
  if (confirmKey) {
    try {
      return ok(await subscriptionByKey(confirmKey));
    } catch (error) {
      return routeFailure(error);
    }
  }

  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  try {
    const canModerate = await groupCan(viewer, "moderate_content");
    const rows = await getDb().many(
      `SELECT s.id,s.item_type,s.item_id,s.active,s.created_at,
         t.title AS topic_title,t.slug AS topic_slug,t.status AS topic_status,t.private AS topic_private,
         t.user_id AS topic_user_id,t.forum_id AS topic_forum_id,
         f.title AS forum_title,f.slug AS forum_slug,f.status AS forum_status
       FROM ry_assembly_subscriptions s
       LEFT JOIN ry_assembly_topics t ON s.item_type='topic' AND t.id=s.item_id
       LEFT JOIN ry_assembly_forums f ON s.item_type='forum' AND f.id=s.item_id
       WHERE s.user_id=$1 AND s.item_type IN ('topic','forum')
       ORDER BY s.active DESC,s.created_at DESC,s.id DESC`,
      user.id,
    );
    const items: any[] = [];
    for (const row of rows) items.push(await ownSubscriptionRow(row, viewer, user.id, canModerate));
    return ok({ items });
  } catch (error) {
    return routeFailure(error);
  }
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const body = await readBody(req);
  const action = String(body.action || "");
  const confirmKey = String(body.confirm_key || url.searchParams.get("confirm_key") || "");

  if (action === "confirm" || action === "unsubscribe" || confirmKey) {
    const tokenAction = action === "confirm" || action === "unsubscribe" ? action : "unsubscribe";
    try {
      return ok(await changeTokenSubscription(confirmKey, tokenAction));
    } catch (error) {
      return routeFailure(error);
    }
  }

  const { user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  if (action !== "remove") return fail("Unknown action", 400);
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return fail("A subscription is required.", 400);
  try {
    const removed = await getDb().one(
      "UPDATE ry_assembly_subscriptions SET active=0 WHERE id=$1 AND user_id=$2 RETURNING id",
      id, user.id,
    );
    if (!removed) return fail("Subscription not found.", 404);
    return ok({ removed: true, id: Number(removed.id), active: false });
  } catch (error) {
    return routeFailure(error);
  }
}

async function ownSubscriptionRow(row: any, viewer: ReturnType<typeof viewerFromUser>, userId: number, canModerate: boolean): Promise<any> {
  const result: any = {
    id: Number(row.id),
    itemType: String(row.item_type),
    itemId: Number(row.item_id),
    active: !!row.active,
    createdAt: row.created_at,
    title: null,
    slug: null,
    accessible: false,
  };
  if (row.item_type === "topic") {
    if (!row.topic_title) return result;
    const forum = row.topic_forum_id ? await getForum(Number(row.topic_forum_id)) : null;
    if (!forum || !(await forumCan(viewer, forum, "view"))) return result;
    if (forum.status !== "active" && !canModerate) return result;
    if (row.topic_status !== "approved" && Number(row.topic_user_id) !== userId && !canModerate) return result;
    if (row.topic_private && Number(row.topic_user_id) !== userId && !canModerate) return result;
    return { ...result, title: row.topic_title, slug: row.topic_slug, accessible: true };
  }
  if (row.item_type === "forum") {
    if (!row.forum_title) return result;
    const forum = row.forum_slug ? await getForum(Number(row.item_id)) : null;
    if (!forum || !(await forumCan(viewer, forum, "view"))) return result;
    if (forum.status !== "active" && !canModerate) return result;
    return { ...result, title: row.forum_title, slug: row.forum_slug, accessible: true };
  }
  return result;
}

async function subscriptionByKey(confirmKey: string): Promise<any> {
  const key = validConfirmKey(confirmKey);
  const row = await getDb().one(
    `SELECT s.id,s.item_type,s.item_id,s.active,s.user_id,s.created_at,
       t.title AS topic_title,t.slug AS topic_slug,
       f.title AS forum_title,f.slug AS forum_slug
     FROM ry_assembly_subscriptions s
     LEFT JOIN ry_assembly_topics t ON s.item_type='topic' AND t.id=s.item_id
     LEFT JOIN ry_assembly_forums f ON s.item_type='forum' AND f.id=s.item_id
     WHERE s.confirm_key=$1 ORDER BY s.id DESC LIMIT 1`,
    key,
  );
  if (!row) throw new Error("Subscription not found.");
  return tokenSubscriptionRow(row);
}

async function changeTokenSubscription(confirmKey: string, action: "confirm" | "unsubscribe"): Promise<any> {
  const key = validConfirmKey(confirmKey);
  return withTransaction(async () => {
    const row = await getDb().one(
      "SELECT * FROM ry_assembly_subscriptions WHERE confirm_key=$1 ORDER BY id DESC LIMIT 1 FOR UPDATE",
      key,
    );
    if (!row) throw new Error("Subscription not found.");
    if (action === "confirm") {
      if (Number(row.user_id) !== 0) throw new Error("This subscription does not require email confirmation.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(row.email || ""))) throw new Error("Subscription email is missing.");
      const item = row.item_type === "topic"
        ? await getTopic(Number(row.item_id))
        : row.item_type === "forum" ? await getForum(Number(row.item_id)) : null;
      if (!item) throw new Error("Subscription item not found.");
      if (!row.active) await getDb().execute("UPDATE ry_assembly_subscriptions SET active=1 WHERE id=$1", row.id);
    } else if (row.active) {
      await getDb().execute("UPDATE ry_assembly_subscriptions SET active=0 WHERE id=$1", row.id);
    }
    const current = await getDb().one("SELECT * FROM ry_assembly_subscriptions WHERE id=$1", row.id);
    return tokenSubscriptionRow(current);
  });
}

function tokenSubscriptionRow(row: any): any {
  const topic = row.item_type === "topic";
  return {
    id: Number(row.id),
    itemType: String(row.item_type),
    itemId: Number(row.item_id),
    active: !!row.active,
    canConfirm: Number(row.user_id) === 0 && !row.active,
    title: topic ? row.topic_title : row.forum_title,
    slug: topic ? row.topic_slug : row.forum_slug,
    createdAt: row.created_at,
  };
}

function validConfirmKey(value: string): string {
  const key = String(value || "").trim();
  if (!/^[a-f0-9]{32}$/i.test(key)) throw new Error("Invalid subscription key.");
  return key.toLowerCase();
}

function routeFailure(error: unknown): Response {
  const message = error instanceof Error ? error.message : "";
  if (/not found/i.test(message)) return fail(message, 404);
  if (/does not require/i.test(message)) return fail(message, 403);
  if (message) return fail(message, 400);
  return fail("Unable to complete this action.", 500);
}
