import { getDb, now, withTransaction } from "@/lib/db";
import { deleteMedia } from "@/lib/media";
import { getAssemblySettings } from "./settings";

function normalizeIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((item) => Math.trunc(Number(item))).filter((id) => Number.isInteger(id) && id > 0)));
}

export async function registerUpload(mediaId: number, userId: number, forumId: number): Promise<void> {
  await getDb().execute(
    "INSERT INTO ry_assembly_uploads (media_id,user_id,forum_id,created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (media_id) DO NOTHING",
    mediaId, userId, forumId, now(),
  );
}

export async function attachToPost(postId: number, mediaIds: unknown, userId: number, forumId: number): Promise<void> {
  const ids = normalizeIds(mediaIds);
  if (!ids.length) return;
  const settings = await getAssemblySettings();
  if (ids.length > settings.attachmentsPerPost) throw new Error(`You can attach at most ${settings.attachmentsPerPost} files.`);
  await withTransaction(async () => {
    const db = getDb();
    const post = await db.one("SELECT id,forum_id FROM ry_assembly_posts WHERE id=$1", postId);
    if (!post || Number(post.forum_id) !== forumId) throw new Error("Post not found.");
    const existing = Number((await db.one("SELECT COUNT(*)::int AS count FROM ry_assembly_post_attachments WHERE post_id=$1", postId)).count || 0);
    if (existing + ids.length > settings.attachmentsPerPost) throw new Error(`You can attach at most ${settings.attachmentsPerPost} files.`);
    const uploads = await db.many(
      `SELECT u.media_id FROM ry_assembly_uploads u
       LEFT JOIN ry_assembly_post_attachments a ON a.media_id=u.media_id
       WHERE u.media_id=ANY($1::int[]) AND u.user_id=$2 AND u.forum_id=$3 AND a.id IS NULL
       FOR UPDATE OF u`, ids, userId, forumId,
    );
    if (uploads.length !== ids.length) throw new Error("One or more attachments are invalid or already attached.");
    for (const [position, mediaId] of ids.entries()) {
      await db.execute(
        "INSERT INTO ry_assembly_post_attachments (post_id,media_id,position,created_at) VALUES ($1,$2,$3,$4)",
        postId, mediaId, existing + position, now(),
      );
    }
    await syncTopicAttachmentFlag(postId);
  });
}

export async function replacePostAttachments(postId: number, mediaIds: unknown, userId: number, forumId: number): Promise<void> {
  const ids = normalizeIds(mediaIds);
  const settings = await getAssemblySettings();
  if (ids.length > settings.attachmentsPerPost) throw new Error(`You can attach at most ${settings.attachmentsPerPost} files.`);
  let removedIds: number[] = [];
  await withTransaction(async () => {
    const db = getDb();
    const post = await db.one("SELECT id,forum_id,topic_id,is_first_post FROM ry_assembly_posts WHERE id=$1", postId);
    if (!post || Number(post.forum_id) !== forumId) throw new Error("Post not found.");
    const current = await db.many("SELECT media_id FROM ry_assembly_post_attachments WHERE post_id=$1 ORDER BY position,id", postId);
    const currentIds = current.map((row) => Number(row.media_id));
    const retained = ids.filter((id) => currentIds.includes(id));
    const additions = ids.filter((id) => !currentIds.includes(id));
    removedIds = currentIds.filter((id) => !retained.includes(id));
    if (retained.length + additions.length !== ids.length) throw new Error("Invalid attachment list.");
    await db.execute("DELETE FROM ry_assembly_post_attachments WHERE post_id=$1 AND media_id<>ALL($2::int[])", postId, retained);
    await attachToPost(postId, additions, userId, forumId);
    for (const [position, mediaId] of ids.entries()) {
      await db.execute("UPDATE ry_assembly_post_attachments SET position=$2 WHERE post_id=$1 AND media_id=$3", position, postId, mediaId);
    }
    await syncTopicAttachmentFlag(postId);
  });
  for (const mediaId of removedIds) await deleteMedia(mediaId);
}

export async function listAttachments(postIds: number[]): Promise<Record<number, any[]>> {
  const result: Record<number, any[]> = {};
  if (!postIds.length) return result;
  const rows = await getDb().many(
    `SELECT a.post_id,a.id,a.media_id,a.position,m.filename,m.mime,m.size,m.created_at
     FROM ry_assembly_post_attachments a JOIN media m ON m.id=a.media_id
     WHERE a.post_id=ANY($1::int[]) ORDER BY a.post_id,a.position,a.id`, postIds,
  );
  for (const row of rows) {
    (result[Number(row.post_id)] ||= []).push({
      id: Number(row.id), media_id: Number(row.media_id), filename: row.filename,
      mime: row.mime, size: Number(row.size), created_at: row.created_at,
      url: `/api/assembly/attachments/${row.media_id}`,
    });
  }
  return result;
}

export async function hydratePostAttachments<T extends { id: number }>(posts: T[]): Promise<Array<T & { attachments: any[] }>> {
  const attachments = await listAttachments(posts.map((post) => Number(post.id)));
  return posts.map((post) => ({ ...post, attachments: attachments[Number(post.id)] || [] }));
}

export async function syncTopicAttachmentFlag(postId: number): Promise<void> {
  await getDb().execute(
    `UPDATE ry_assembly_topics SET has_attachment=CASE WHEN EXISTS
      (SELECT 1 FROM ry_assembly_post_attachments a JOIN ry_assembly_posts p ON p.id=a.post_id
       WHERE p.topic_id=(SELECT topic_id FROM ry_assembly_posts WHERE id=$1)) THEN 1 ELSE 0 END,
      updated_at=$2 WHERE id=(SELECT topic_id FROM ry_assembly_posts WHERE id=$1)`,
    postId, now(),
  );
}

export async function cleanupOrphanUploads(): Promise<number> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const rows = await getDb().many(
    `SELECT u.media_id FROM ry_assembly_uploads u
     LEFT JOIN ry_assembly_post_attachments a ON a.media_id=u.media_id
     WHERE a.id IS NULL AND u.created_at<$1 ORDER BY u.media_id LIMIT 100`, cutoff,
  );
  for (const row of rows) await deleteMedia(Number(row.media_id));
  return rows.length;
}
