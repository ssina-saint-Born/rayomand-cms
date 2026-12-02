import { getDb, now } from "@/lib/db";
import { ACCESS_PRESETS, ASSEMBLY_ACCESS_LEVELS } from "./types";
import { forumCan, type AssemblyViewer } from "./permissions";
import { json, uniqueTableSlug } from "./utils";

export interface ForumInput {
  title: string;
  slug?: string;
  description?: string;
  parentId?: number;
  icon?: string;
  coverMediaId?: number;
  coverHeight?: number;
  permissions?: Record<string, string>;
  metaTitle?: string;
  metaDescription?: string;
  status?: string;
  isCategory?: boolean;
  layout?: number;
  sortOrder?: number;
  color?: string;
  type?: string;
}

function normalizePermissions(input?: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (ASSEMBLY_ACCESS_LEVELS.includes(value as any)) result[String(key)] = value;
  }
  return result;
}

export async function listForums(options: { includeInactive?: boolean; viewer?: AssemblyViewer } = {}): Promise<any[]> {
  await ensureAssemblyDefaultsLazy();
  const rows = await getDb().many(
    `SELECT * FROM ry_assembly_forums ${options.includeInactive ? "" : "WHERE status='active'"} ORDER BY parent_id, sort_order, title`,
  );
  const result: any[] = [];
  for (const row of rows) {
    const forum = { ...row, permissions: json(row.permissions) };
    if (!options.viewer || await forumCan(options.viewer, forum, "view")) result.push(forum);
  }
  return result;
}

export async function getForum(id: number): Promise<any | null> {
  const row = await getDb().one("SELECT * FROM ry_assembly_forums WHERE id=$1", id);
  return row ? { ...row, permissions: json(row.permissions) } : null;
}

export async function getForumBySlug(slug: string): Promise<any | null> {
  const row = await getDb().one("SELECT * FROM ry_assembly_forums WHERE slug=$1", slug);
  return row ? { ...row, permissions: json(row.permissions) } : null;
}

export async function childForumIds(id: number): Promise<number[]> {
  const rows = await getDb().many(
    `WITH RECURSIVE tree AS (
      SELECT id FROM ry_assembly_forums WHERE id=$1
      UNION ALL SELECT f.id FROM ry_assembly_forums f JOIN tree t ON f.parent_id=t.id
    ) SELECT id FROM tree`, id,
  );
  return rows.map((row) => Number(row.id));
}

export async function createForum(input: ForumInput): Promise<any> {
  const title = String(input.title || "").trim().slice(0, 255);
  if (!title) throw new Error("Forum title is required.");
  const parentId = Math.trunc(Number(input.parentId) || 0);
  const slug = await uniqueTableSlug("ry_assembly_forums", input.slug || title);
  const parent = parentId ? await getForum(parentId) : null;
  if (parentId && !parent) throw new Error("Parent forum not found.");
  const permissions = normalizePermissions(input.permissions || (parent ? parent.permissions : undefined));
  const permissionsWithDefaults = {
    "1": "full", "2": "moderator", "3": "standard", "4": "read", "5": "standard", ...permissions,
  };
  const isCategory = parentId === 0 || !!input.isCategory;
  const row = await getDb().one(
    `INSERT INTO ry_assembly_forums
      (title,slug,description,parent_id,icon,cover_media_id,cover_height,permissions,meta_title,meta_description,
       status,is_category,layout,sort_order,color,type,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
    title, slug, String(input.description || "").slice(0, 5000), parentId, String(input.icon || "").slice(0, 100),
    Math.trunc(Number(input.coverMediaId) || 0), Math.max(50, Math.min(1000, Math.trunc(Number(input.coverHeight) || 150))),
    JSON.stringify(permissionsWithDefaults), String(input.metaTitle || "").slice(0, 255), String(input.metaDescription || "").slice(0, 500),
    input.status === "inactive" ? "inactive" : "active", isCategory ? 1 : 0,
    Math.max(1, Math.min(5, Math.trunc(Number(input.layout) || parent?.layout || 1))),
    Math.trunc(Number(input.sortOrder) || 0), String(input.color || "").slice(0, 50), isCategory ? "forum" : String(input.type || "forum").slice(0, 50), now(), now(),
  );
  return { ...row, permissions: permissionsWithDefaults };
}

export async function updateForum(id: number, input: Partial<ForumInput>): Promise<any | null> {
  const current = await getForum(id);
  if (!current) return null;
  const parentId = input.parentId === undefined ? Number(current.parent_id) : Math.trunc(Number(input.parentId) || 0);
  if (parentId === id) throw new Error("A forum cannot be its own parent.");
  if (parentId && (await childForumIds(id)).includes(parentId)) throw new Error("A forum cannot be moved under its descendant.");
  const parent = parentId ? await getForum(parentId) : null;
  if (parentId && !parent) throw new Error("Parent forum not found.");
  const title = input.title === undefined ? current.title : String(input.title).trim().slice(0, 255);
  if (!title) throw new Error("Forum title is required.");
  const slug = input.slug ? await uniqueTableSlug("ry_assembly_forums", input.slug, id) : current.slug;
  const permissions = normalizePermissions(input.permissions || current.permissions);
  const layout = Math.max(1, Math.min(5, Math.trunc(Number(input.layout ?? current.layout) || 1)));
  await getDb().execute(
    `UPDATE ry_assembly_forums SET title=$2,slug=$3,description=$4,parent_id=$5,icon=$6,cover_media_id=$7,cover_height=$8,permissions=$9::jsonb,
      meta_title=$10,meta_description=$11,status=$12,is_category=$13,layout=$14,sort_order=$15,color=$16,type=$17,updated_at=$18 WHERE id=$1`,
    id, title, slug, String(input.description ?? current.description ?? "").slice(0, 5000), parentId,
    String(input.icon ?? current.icon ?? "").slice(0, 100), Math.trunc(Number(input.coverMediaId ?? current.cover_media_id) || 0),
    Math.max(50, Math.min(1000, Math.trunc(Number(input.coverHeight ?? current.cover_height) || 150))), JSON.stringify(permissions),
    String(input.metaTitle ?? current.meta_title ?? "").slice(0, 255), String(input.metaDescription ?? current.meta_description ?? "").slice(0, 500),
    input.status === "inactive" ? "inactive" : "active", parentId === 0 ? 1 : Math.trunc(Number(input.isCategory ?? current.is_category) || 0),
    layout, Math.trunc(Number(input.sortOrder ?? current.sort_order) || 0), String(input.color ?? current.color ?? "").slice(0, 50),
    String(input.type ?? current.type ?? "forum").slice(0, 50), now(),
  );
  if (input.layout) {
    for (const childId of await childForumIds(id)) {
      if (childId !== id) await getDb().execute("UPDATE ry_assembly_forums SET layout=$2,updated_at=$3 WHERE id=$1", childId, layout, now());
    }
  }
  return getForum(id);
}

export async function deleteForum(id: number): Promise<void> {
  const ids = await childForumIds(id);
  if (!ids.length) return;
  const authors = await getDb().many(
    `SELECT DISTINCT user_id FROM ry_assembly_topics WHERE forum_id=ANY($1::int[]) AND user_id<>0
     UNION SELECT DISTINCT user_id FROM ry_assembly_posts WHERE forum_id=ANY($1::int[]) AND user_id<>0`, ids,
  );
  for (const forumId of ids) {
    const topics = await getDb().many("SELECT id FROM ry_assembly_topics WHERE forum_id=$1", forumId);
    for (const topic of topics) await deleteTopicRows(Number(topic.id));
  }
  await getDb().execute("DELETE FROM ry_assembly_subscriptions WHERE item_type='forum' AND item_id=ANY($1::int[])", ids);
  await getDb().execute("DELETE FROM ry_assembly_prefixes WHERE forum_id=ANY($1::int[])", ids);
  await getDb().execute(`DELETE FROM ry_assembly_forums WHERE id = ANY($1::int[])`, ids);
  const { rebuildMemberStats } = await import("./members");
  for (const author of authors) await rebuildMemberStats(Number(author.user_id));
  await rebuildAllTagCounts();
}

export async function mergeForums(sourceId: number, targetId: number): Promise<void> {
  if (sourceId === targetId) throw new Error("Choose two different forums.");
  const target = await getForum(targetId);
  const source = await getForum(sourceId);
  if (!target || !source) throw new Error("Forum not found.");
  if ((await childForumIds(sourceId)).includes(targetId)) throw new Error("Cannot merge a forum into its descendant.");
  await getDb().execute("UPDATE ry_assembly_forums SET parent_id=$2,layout=$3,updated_at=$4 WHERE parent_id=$1", sourceId, targetId, target.layout, now());
  await getDb().execute("UPDATE ry_assembly_topics SET forum_id=$2 WHERE forum_id=$1", sourceId, targetId);
  await getDb().execute("UPDATE ry_assembly_posts SET forum_id=$2 WHERE forum_id=$1", sourceId, targetId);
  await getDb().execute("UPDATE ry_assembly_subscriptions SET item_id=$2 WHERE item_type='forum' AND item_id=$1", sourceId, targetId);
  await getDb().execute("DELETE FROM ry_assembly_prefixes WHERE forum_id=$1", sourceId);
  await getDb().execute("DELETE FROM ry_assembly_forums WHERE id=$1", sourceId);
  await rebuildForumStats(targetId);
}

export async function rebuildForumStats(id: number): Promise<void> {
  let currentId = id;
  const visited = new Set<number>();
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const ids = await childForumIds(currentId);
    const stats = await getDb().one(
      `SELECT
        (SELECT COUNT(*) FROM ry_assembly_topics WHERE forum_id=ANY($1::int[]) AND status='approved' AND private=0)::int AS topics,
        (SELECT COUNT(*) FROM ry_assembly_posts WHERE forum_id=ANY($1::int[]) AND status='approved' AND private=0)::int AS posts,
        (SELECT id FROM ry_assembly_topics WHERE forum_id=ANY($1::int[]) AND status='approved' AND private=0 ORDER BY last_post_at DESC,id DESC LIMIT 1) AS last_topic_id,
        (SELECT id FROM ry_assembly_posts WHERE forum_id=ANY($1::int[]) AND status='approved' AND private=0 ORDER BY created_at DESC,id DESC LIMIT 1) AS last_post_id,
        (SELECT user_id FROM ry_assembly_posts WHERE forum_id=ANY($1::int[]) AND status='approved' AND private=0 ORDER BY created_at DESC,id DESC LIMIT 1) AS last_user_id,
        (SELECT MAX(created_at) FROM ry_assembly_posts WHERE forum_id=ANY($1::int[]) AND status='approved' AND private=0) AS last_post_at`, ids,
    );
    await getDb().execute(
      "UPDATE ry_assembly_forums SET topics=$2,posts=$3,last_topic_id=$4,last_post_id=$5,last_user_id=$6,last_post_at=$7 WHERE id=$1",
      currentId, stats.topics || 0, stats.posts || 0, stats.last_topic_id || 0, stats.last_post_id || 0, stats.last_user_id || 0, stats.last_post_at || "",
    );
    const parent = await getDb().one("SELECT parent_id FROM ry_assembly_forums WHERE id=$1", currentId);
    currentId = Number(parent?.parent_id) || 0;
  }
}

async function ensureAssemblyDefaultsLazy(): Promise<void> {
  const { ensureAssemblyDefaults } = await import("./settings");
  await ensureAssemblyDefaults();
}

async function deleteTopicRows(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_assembly_postmeta WHERE topic_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_post_attachments WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_revisions WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_bookmarks WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_reactions WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_posts WHERE topic_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_subscriptions WHERE item_type='topic' AND item_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_topics WHERE id=$1", id);
}

async function rebuildAllTagCounts(): Promise<void> {
  await getDb().execute(
    `UPDATE ry_assembly_tags SET count=(SELECT COUNT(*) FROM ry_assembly_topics t WHERE t.tags::jsonb ? tag)`,
  );
  await getDb().execute(
    `DELETE FROM ry_assembly_tags WHERE NOT EXISTS (SELECT 1 FROM ry_assembly_topics t WHERE t.tags::jsonb ? tag)`,
  );
}

export { ACCESS_PRESETS };
