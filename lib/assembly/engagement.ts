import { getDb, now } from "@/lib/db";
import { accessibleForumIds } from "./access";
import { groupCan, type AssemblyViewer } from "./permissions";
import { randomKey } from "./utils";

export async function toggleSubscription(itemType: string, itemId: number, userId: number, email: string): Promise<{ active: boolean }> {
  const existing = await getDb().one(
    "SELECT id,active FROM ry_assembly_subscriptions WHERE item_type=$1 AND item_id=$2 AND user_id=$3", itemType, itemId, userId,
  );
  if (existing) {
    const active = existing.active ? 0 : 1;
    await getDb().execute("UPDATE ry_assembly_subscriptions SET active=$2 WHERE id=$1", existing.id, active);
    return { active: !!active };
  }
  await getDb().execute(
    `INSERT INTO ry_assembly_subscriptions (item_id,item_type,user_id,active,name,email,confirm_key,created_at) VALUES ($1,$2,$3,1,'',$4,$5,$6)`,
    itemId, itemType, userId, email, randomKey(), now(),
  );
  return { active: true };
}

export async function isSubscribed(itemType: string, itemId: number, userId: number): Promise<boolean> {
  if (!userId) return false;
  const row = await getDb().one(
    "SELECT id FROM ry_assembly_subscriptions WHERE item_type=$1 AND item_id=$2 AND user_id=$3 AND active=1", itemType, itemId, userId,
  );
  return !!row;
}

export async function subscriptionRecipients(itemType: string, itemId: number, excludeUserId: number): Promise<Array<{ userId: number; email: string }>> {
  const rows = await getDb().many(
    `SELECT s.user_id,COALESCE(u.email,s.email) AS email FROM ry_assembly_subscriptions s LEFT JOIN users u ON u.id=s.user_id
     WHERE s.item_type=$1 AND s.item_id=$2 AND s.active=1 AND s.user_id<>$3 AND COALESCE(u.email,s.email)<>''`,
    itemType, itemId, excludeUserId,
  );
  return rows.map((row) => ({ userId: Number(row.user_id) || 0, email: String(row.email) })).filter((row) => row.email);
}

export async function toggleFollow(userId: number, targetUserId: number): Promise<{ active: boolean }> {
  if (userId === targetUserId) throw new Error("You cannot follow yourself.");
  const existing = await getDb().one(
    "SELECT id,active FROM ry_assembly_follows WHERE item_type='user' AND item_id=$1 AND user_id=$2", targetUserId, userId,
  );
  if (existing) {
    const active = existing.active ? 0 : 1;
    await getDb().execute("UPDATE ry_assembly_follows SET active=$2 WHERE id=$1", existing.id, active);
    return { active: !!active };
  }
  await getDb().execute(
    "INSERT INTO ry_assembly_follows (item_id,item_type,user_id,active,created_at) VALUES ($1,'user',$2,1,$3)",
    targetUserId, userId, now(),
  );
  return { active: true };
}

export async function followUserIds(targetUserId: number, excludeUserId: number): Promise<number[]> {
  const rows = await getDb().many(
    "SELECT user_id FROM ry_assembly_follows WHERE item_type='user' AND item_id=$1 AND active=1 AND user_id<>$2", targetUserId, excludeUserId,
  );
  return rows.map((row) => Number(row.user_id));
}

export async function isFollowing(userId: number, targetUserId: number): Promise<boolean> {
  if (!userId || !targetUserId || userId === targetUserId) return false;
  const row = await getDb().one(
    "SELECT id FROM ry_assembly_follows WHERE item_type='user' AND item_id=$1 AND user_id=$2 AND active=1", targetUserId, userId,
  );
  return !!row;
}

export async function toggleBookmark(userId: number, postId: number): Promise<{ active: boolean }> {
  const existing = await getDb().one("SELECT id,status FROM ry_assembly_bookmarks WHERE user_id=$1 AND post_id=$2", userId, postId);
  if (existing) {
    const active = existing.status ? 0 : 1;
    await getDb().execute("UPDATE ry_assembly_bookmarks SET status=$2 WHERE id=$1", existing.id, active);
    return { active: !!active };
  }
  await getDb().execute("INSERT INTO ry_assembly_bookmarks (user_id,post_id,created_at) VALUES ($1,$2,$3)", userId, postId, now());
  return { active: true };
}

export async function listBookmarks(userId: number, viewer?: AssemblyViewer): Promise<any[]> {
  const forumIds = viewer ? await accessibleForumIds(viewer, viewer.role === "administrator") : [];
  if (viewer && !forumIds.length) return [];
  const moderator = viewer ? await groupCan(viewer, "moderate_content") : false;
  const values: any[] = [userId];
  const clauses = ["b.user_id=$1", "b.status=1"];
  if (viewer) {
    values.push(forumIds);
    clauses.push(`t.forum_id=ANY($2::int[])`);
  } else {
    clauses.push("t.status='approved'", "t.private=0", "p.status='approved'", "p.private=0");
  }
  if (!moderator) {
    values.push(userId);
    clauses.push(`(t.status='approved' OR t.status<>'spam' AND t.user_id=$${values.length})`);
    values.push(userId);
    clauses.push(`(p.status='approved' OR p.status<>'spam' AND p.user_id=$${values.length})`);
    values.push(userId);
    clauses.push(`(t.private=0 OR t.user_id=$${values.length})`);
    values.push(userId);
    clauses.push(`(p.private=0 OR p.user_id=$${values.length})`);
  }
  return getDb().many(
    `SELECT p.id,p.body,p.created_at,t.id AS topic_id,t.title AS topic_title,t.slug AS topic_slug
     FROM ry_assembly_bookmarks b JOIN ry_assembly_posts p ON p.id=b.post_id
     JOIN ry_assembly_topics t ON t.id=p.topic_id WHERE ${clauses.join(" AND ")} ORDER BY b.created_at DESC`, ...values,
  );
}

export async function toggleReaction(userId: number, postId: number, reaction: string, type = "up"): Promise<{ active: boolean; counts: Record<string, number> }> {
  const existing = await getDb().one(
    "SELECT id FROM ry_assembly_reactions WHERE user_id=$1 AND post_id=$2 AND type=$3", userId, postId, type,
  );
  if (existing) {
    await getDb().execute("DELETE FROM ry_assembly_reactions WHERE id=$1", existing.id);
  } else {
    const post = await getDb().one("SELECT user_id FROM ry_assembly_posts WHERE id=$1", postId);
    await getDb().execute(
      "INSERT INTO ry_assembly_reactions (user_id,post_id,post_user_id,reaction,type,created_at) VALUES ($1,$2,$3,$4,$5,$6)",
      userId, postId, post?.user_id || 0, reaction, type, now(),
    );
  }
  const rows = await getDb().many("SELECT reaction,COUNT(*)::int AS count FROM ry_assembly_reactions WHERE post_id=$1 GROUP BY reaction", postId);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.reaction] = Number(row.count);
  await getDb().execute(
    "UPDATE ry_assembly_posts SET likes=(SELECT COUNT(*) FROM ry_assembly_reactions WHERE post_id=$1) WHERE id=$1", postId,
  );
  return { active: !existing, counts };
}

export async function reactionCounts(postId: number): Promise<Record<string, number>> {
  const rows = await getDb().many("SELECT reaction,COUNT(*)::int AS count FROM ry_assembly_reactions WHERE post_id=$1 GROUP BY reaction", postId);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.reaction] = Number(row.count);
  return counts;
}
