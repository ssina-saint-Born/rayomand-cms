import { getDb, now, withTransaction } from "@/lib/db";
import { getAssemblySettings } from "./settings";
import { rebuildForumStats } from "./forums";
import { rebuildTopicStats } from "./topics";
import { ensureProfile, rebuildMemberStats } from "./members";
import { safeEscapeHtml } from "./utils";
import { attachToPost, hydratePostAttachments } from "./attachments";
import { checkSubmission, recordSubmission } from "./abuse";
import { deleteMedia } from "@/lib/media";

export interface PostInput {
  topicId: number;
  body: string;
  userId: number;
  parentId?: number;
  title?: string;
  status?: string;
  private?: boolean;
  guestName?: string;
  guestEmail?: string;
  attachmentIds?: number[];
  submissionIdentity?: string;
  submissionAction?: string;
}

export async function listPosts(options: {
  topicId: number; status?: string; limit?: number; offset?: number; includePrivate?: boolean;
  includeUnapproved?: boolean; viewerId?: number; includeSensitive?: boolean;
}): Promise<{ items: any[]; total: number }> {
  const settings = await getAssemblySettings();
  const clauses = ["topic_id=$1"];
  const values: any[] = [options.topicId];
  if (options.status) { values.push(options.status); clauses.push(`status=$${values.length}`); }
  else if (!options.includeUnapproved) {
    // Public readers only see approved replies; the author still sees their own
    // pending/spam posts so they are not silently lost.
    if (options.viewerId) {
      values.push(options.viewerId);
      clauses.push(`(status='approved' OR user_id=$${values.length})`);
    } else {
      clauses.push("status='approved'");
    }
  }
  if (!options.includePrivate) {
    if (options.viewerId) {
      values.push(options.viewerId);
      clauses.push(`(private=0 OR user_id=$${values.length})`);
    } else clauses.push("private=0");
  }
  const where = clauses.join(" AND ");
  const total = Number((await getDb().one(`SELECT COUNT(*)::int AS count FROM ry_assembly_posts WHERE ${where}`, ...values)).count || 0);
  const limit = Math.max(1, Math.min(200, options.limit || settings.postsPerPage));
  const offset = Math.max(0, options.offset || 0);
  const rows = await getDb().many(
    `SELECT p.*, u.display_name, u.role FROM ry_assembly_posts p LEFT JOIN users u ON u.id=p.user_id WHERE ${where}
     ORDER BY p.is_first_post DESC, p.created_at ASC, p.id ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    ...values, limit, offset,
  );
  const items = options.includeSensitive ? rows : rows.map(sanitizePost);
  return { items: await hydratePostAttachments(items), total };
}

export function sanitizePost(post: any): any {
  if (!post) return null;
  const { guest_email, guestEmail, ...safe } = post;
  return safe;
}

export async function getPost(id: number): Promise<any | null> {
  return getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", id) || null;
}

export async function createPost(input: PostInput): Promise<any> {
  return withTransaction(async () => {
  const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", input.topicId);
  if (!topic) throw new Error("Topic not found.");
  if (topic.closed) throw new Error("This topic is closed.");
  const settings = await getAssemblySettings();
  const body = String(input.body || "").trim();
  if (body.length < settings.minBodyLength) throw new Error("Reply is too short.");
  if (input.submissionIdentity) await checkSubmission({
    identity: input.submissionIdentity, action: input.submissionAction || "create_reply",
    body, isGuest: input.userId === 0,
  });
  const parentId = Math.trunc(Number(input.parentId) || 0);
  let root = -1;
  if (parentId) {
    const parent = await getDb().one("SELECT id,root FROM ry_assembly_posts WHERE id=$1 AND topic_id=$2", parentId, input.topicId);
    if (!parent) throw new Error("Parent reply not found.");
    root = Number(parent.root) > 0 ? Number(parent.root) : Number(parent.id);
  }
  const status = input.status || (settings.moderation ? "pending" : "approved");
  const row = await getDb().one(
    `INSERT INTO ry_assembly_posts
      (parent_id,forum_id,topic_id,user_id,title,body,created_at,updated_at,status,private,guest_name,guest_email,root)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12) RETURNING *`,
    parentId, topic.forum_id, input.topicId, input.userId, input.title || `RE: ${topic.title}`, safeEscapeHtml(body), now(),
    status, input.private === undefined ? (topic.private ? 1 : 0) : (input.private ? 1 : 0), input.guestName || "", input.guestEmail || "", root,
  );
  await rebuildTopicStats(input.topicId);
  await attachToPost(Number(row.id), input.attachmentIds, input.userId, topic.forum_id);
  await rebuildForumStats(topic.forum_id);
  await ensureProfile(input.userId);
  await rebuildMemberStats(input.userId);
  if (input.submissionIdentity) await recordSubmission(input.submissionIdentity, input.submissionAction || "create_reply");
  return sanitizePost(row);
  });
}

export async function updatePost(id: number, body: string, userId: number, canEditAny = false): Promise<any | null> {
  const post = await getPost(id);
  if (!post) return null;
  if (!canEditAny && post.user_id !== userId) throw new Error("You cannot edit this reply.");
  const settings = await getAssemblySettings();
  const clean = safeEscapeHtml(String(body || "").trim());
  if (clean.length < settings.minBodyLength) throw new Error("Reply is too short.");
  await getDb().execute("UPDATE ry_assembly_posts SET body=$2,updated_at=$3 WHERE id=$1", id, clean, now());
  if (settings.revisions) {
    await getDb().execute(
      "INSERT INTO ry_assembly_revisions (user_id,post_id,body,version,created_at) VALUES ($1,$2,$3,(SELECT COALESCE(MAX(version),0)+1 FROM ry_assembly_revisions WHERE post_id=$2),$4)",
      userId, id, clean, now(),
    );
  }
  return sanitizePost(await getPost(id));
}

export async function deletePost(id: number, userId: number, canDeleteAny = false): Promise<void> {
  const post = await getPost(id);
  if (!post) return;
  if (!canDeleteAny && post.user_id !== userId) throw new Error("You cannot delete this reply.");
  if (post.is_first_post) throw new Error("Delete the whole topic instead.");
  const memberIds = new Set<number>([Number(post.user_id) || 0]);
  const reactionMembers = await getDb().many(
    `SELECT user_id FROM ry_assembly_reactions WHERE post_id=$1 AND user_id<>0
     UNION
     SELECT post_user_id FROM ry_assembly_reactions WHERE post_id=$1 AND post_user_id<>0`, id,
  );
  for (const row of reactionMembers) memberIds.add(Number(row.user_id));
  memberIds.delete(0);
  const children = await getDb().many("SELECT id FROM ry_assembly_posts WHERE parent_id=$1", id);
  for (const child of children) await getDb().execute("UPDATE ry_assembly_posts SET parent_id=$2 WHERE id=$1", child.id, post.parent_id);
  const mediaIds = (await getDb().many("SELECT media_id FROM ry_assembly_post_attachments WHERE post_id=$1", id)).map((row) => Number(row.media_id));
  await getDb().execute("DELETE FROM ry_assembly_postmeta WHERE post_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_post_attachments WHERE post_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_bookmarks WHERE post_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_reactions WHERE post_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_revisions WHERE post_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_posts WHERE id=$1", id);
  await rebuildTopicStats(post.topic_id);
  if (post.is_answer) await syncSolvedFromAcceptedAnswers(post.topic_id);
  await rebuildForumStats(post.forum_id);
  for (const memberId of memberIds) await rebuildMemberStats(memberId);
  for (const mediaId of mediaIds) await deleteMedia(mediaId);
}

export async function setPostStatus(id: number, status: string): Promise<void> {
  const post = await getPost(id);
  if (!post) return;
  await getDb().execute("UPDATE ry_assembly_posts SET status=$2,updated_at=$3 WHERE id=$1", id, status, now());
  await getDb().execute("UPDATE ry_assembly_postmeta SET status=$2 WHERE post_id=$1", id, status);
  const memberIds = new Set<number>([Number(post.user_id) || 0]);
  if (post.is_first_post) {
    await getDb().execute("UPDATE ry_assembly_topics SET status=$2,updated_at=$3 WHERE id=$1", post.topic_id, status, now());
    await getDb().execute("UPDATE ry_assembly_posts SET status=$2,updated_at=$3 WHERE topic_id=$1", post.topic_id, status, now());
    await getDb().execute("UPDATE ry_assembly_postmeta SET status=$2 WHERE topic_id=$1", post.topic_id, status);
    const topic = await getDb().one("SELECT user_id FROM ry_assembly_topics WHERE id=$1", post.topic_id);
    if (topic?.user_id) memberIds.add(Number(topic.user_id));
    const authors = await getDb().many("SELECT DISTINCT user_id FROM ry_assembly_posts WHERE topic_id=$1 AND user_id<>0", post.topic_id);
    for (const row of authors) memberIds.add(Number(row.user_id));
    await syncSolvedFromAcceptedAnswers(post.topic_id);
  } else if (post.is_answer) {
    await syncSolvedFromAcceptedAnswers(post.topic_id);
  }
  memberIds.delete(0);
  await rebuildTopicStats(post.topic_id);
  await rebuildForumStats(post.forum_id);
  for (const memberId of memberIds) await rebuildMemberStats(memberId);
}

export async function markAnswer(id: number, topicId: number): Promise<void> {
  const topic = await getDb().one("SELECT topic_type FROM ry_assembly_topics WHERE id=$1", topicId);
  if (!topic || topic.topic_type !== "question") throw new Error("Answers can only be selected for question topics.");
  const target = await getDb().one("SELECT id,user_id,status,is_first_post FROM ry_assembly_posts WHERE id=$1 AND topic_id=$2", id, topicId);
  if (!target || target.is_first_post) throw new Error("Reply not found.");
  if (target.status !== "approved") throw new Error("Only approved replies can be accepted as answers.");
  const previous = await getDb().many("SELECT DISTINCT user_id FROM ry_assembly_posts WHERE topic_id=$1 AND is_answer=1 AND user_id<>0", topicId);
  const memberIds = new Set<number>(previous.map((row) => Number(row.user_id)));
  if (target.user_id) memberIds.add(Number(target.user_id));
  await getDb().execute("UPDATE ry_assembly_posts SET is_answer=0 WHERE topic_id=$1", topicId);
  await getDb().execute("UPDATE ry_assembly_posts SET is_answer=1 WHERE id=$1 AND topic_id=$2", id, topicId);
  await rebuildTopicStats(topicId);
  await getDb().execute("UPDATE ry_assembly_topics SET solved=1,updated_at=$2 WHERE id=$1", topicId, now());
  memberIds.delete(0);
  for (const memberId of memberIds) await rebuildMemberStats(memberId);
}

async function syncSolvedFromAcceptedAnswers(topicId: number): Promise<void> {
  const stats = await getDb().one(
    `SELECT COUNT(*) FILTER (WHERE status='approved' AND is_first_post=0 AND is_answer=1)::int AS answers
     FROM ry_assembly_posts WHERE topic_id=$1`, topicId,
  );
  await getDb().execute(
    "UPDATE ry_assembly_topics SET solved=$2,updated_at=$3 WHERE id=$1 AND topic_type='question'",
    topicId, stats.answers > 0 ? 1 : 0, now(),
  );
}

export async function listRevisions(postId: number, userId: number, canViewAny = false): Promise<any[]> {
  return getDb().many(
    `SELECT id,body,version,created_at FROM ry_assembly_revisions WHERE post_id=$1${canViewAny ? "" : " AND user_id=$2"} ORDER BY version DESC LIMIT 30`,
    ...(canViewAny ? [postId] : [postId, userId]),
  );
}
