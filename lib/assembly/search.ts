import { getDb } from "@/lib/db";
import { getAssemblySettings } from "./settings";
import { json } from "./utils";

export async function searchAssembly(query: string, forumIds: number[], moderator = false, tag?: string, type?: string, offset = 0, viewerId = 0): Promise<{ topics: any[]; posts: any[]; members: any[] }> {
  const settings = await getAssemblySettings();
  const term = String(query || "").trim().slice(0, 200);
  const tagValue = String(tag || "").trim().slice(0, 100);
  if (!term && !tagValue) return { topics: [], posts: [], members: [] };
  const needle = `%${term}%`;
  const showTopics = !type || type === "topics";
  const showPosts = !type || type === "posts";
  const topicValues: any[] = [needle, forumIds];
  if (tagValue) topicValues.push(tagValue);
  const topicViewerAt = topicValues.length + 1;
  const topicVisibility = moderator ? "1=1" : `(t.status='approved' AND t.private=0 OR t.status<>'spam' AND t.user_id=$${topicViewerAt})`;
  if (!moderator) topicValues.push(Math.max(0, Math.trunc(Number(viewerId) || 0)));
  const topicLimitAt = topicValues.length + 1;
  topicValues.push(settings.searchMaxResults, Math.max(0, offset));
  const topics = showTopics ? await getDb().many(
    `SELECT t.id,t.title,t.slug,t.forum_id,t.user_id,t.last_post_at,f.title AS forum_title,f.slug AS forum_slug
     FROM ry_assembly_topics t JOIN ry_assembly_forums f ON f.id=t.forum_id
     WHERE t.title ILIKE $1 AND t.forum_id=ANY($2::int[]) AND ${topicVisibility}${tagValue ? " AND t.tags::jsonb ? $3" : ""}
     ORDER BY t.last_post_at DESC,t.id DESC LIMIT $${topicLimitAt} OFFSET $${topicLimitAt + 1}`,
    ...topicValues,
  ) : [];
  const postValues: any[] = [needle, forumIds];
  if (tagValue) postValues.push(tagValue);
  const postViewerAt = postValues.length + 1;
  const postVisibility = moderator ? "1=1" : `((t.status='approved' AND t.private=0 AND p.status='approved' AND p.private=0) OR (t.status<>'spam' AND t.user_id=$${postViewerAt} AND p.status<>'spam' AND (t.private=1 OR p.private=0 OR p.user_id=$${postViewerAt})) OR (t.status<>'spam' AND t.private=0 AND p.status<>'spam' AND p.user_id=$${postViewerAt}))`;
  if (!moderator) postValues.push(Math.max(0, Math.trunc(Number(viewerId) || 0)));
  const postLimitAt = postValues.length + 1;
  postValues.push(settings.searchMaxResults, Math.max(0, offset));
  const posts = showPosts ? await getDb().many(
    `SELECT p.id,p.topic_id,p.user_id,p.created_at,p.body,t.title AS topic_title,t.slug AS topic_slug,f.slug AS forum_slug
     FROM ry_assembly_posts p JOIN ry_assembly_topics t ON t.id=p.topic_id JOIN ry_assembly_forums f ON f.id=t.forum_id
     WHERE p.body ILIKE $1 AND t.forum_id=ANY($2::int[]) AND ${postVisibility}${tagValue ? " AND t.tags::jsonb ? $3" : ""}
     ORDER BY p.created_at DESC,p.id DESC LIMIT $${postLimitAt} OFFSET $${postLimitAt + 1}`,
    ...postValues,
  ) : [];
  const members = term && !tagValue && (!type || type === "members") ? await getDb().many(
    `SELECT u.id,u.username,u.display_name,p.avatar,p.status FROM users u LEFT JOIN ry_assembly_profiles p ON p.user_id=u.id
     WHERE COALESCE(p.status,'active')='active' AND (u.username ILIKE $1 OR u.display_name ILIKE $1)
     ORDER BY u.display_name,u.id LIMIT $2`, needle, Math.min(50, settings.searchMaxResults),
  ) : [];
  return { topics, posts, members: members.map((row) => ({ id: row.id, username: row.username, display_name: row.display_name, avatar: row.avatar })) };
}

export async function rebuildTagCounts(tag?: string): Promise<void> {
  const tagValue = String(tag || "").trim();
  const rows = tagValue
    ? await getDb().many("SELECT tags FROM ry_assembly_topics WHERE status='approved' AND private=0 AND tags::jsonb ? $1", tagValue)
    : await getDb().many("SELECT tags FROM ry_assembly_topics WHERE status='approved' AND private=0");
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = json(row.tags, []);
    if (!Array.isArray(value)) continue;
    for (const item of new Set(value.map((entry) => String(entry || "").trim()).filter(Boolean))) {
      counts.set(item, (counts.get(item) || 0) + 1);
    }
  }
  if (tagValue) {
    const count = counts.get(tagValue) || 0;
    if (count) {
      await getDb().execute(
        "INSERT INTO ry_assembly_tags (tag,count) VALUES ($1,$2) ON CONFLICT (tag) DO UPDATE SET count=EXCLUDED.count",
        tagValue, count,
      );
    } else {
      await getDb().execute("DELETE FROM ry_assembly_tags WHERE tag=$1", tagValue);
    }
    return;
  }
  await getDb().execute("UPDATE ry_assembly_tags SET count=0");
  for (const [item, count] of counts) {
    await getDb().execute(
      "INSERT INTO ry_assembly_tags (tag,count) VALUES ($1,$2) ON CONFLICT (tag) DO UPDATE SET count=EXCLUDED.count",
      item, count,
    );
  }
  await getDb().execute("DELETE FROM ry_assembly_tags WHERE count=0");
}

export async function listTags(): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_assembly_tags ORDER BY count DESC,tag LIMIT 100");
}

export async function getTagCloud(): Promise<Record<string, number>> {
  const rows = await listTags();
  return Object.fromEntries(rows.map((row) => [row.tag, Number(row.count)]));
}
