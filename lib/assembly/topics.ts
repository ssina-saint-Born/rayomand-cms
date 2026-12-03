import { getDb, now, withTransaction } from "@/lib/db";
import { deleteMedia } from "@/lib/media";
import { getAssemblySettings } from "./settings";
import { rebuildForumStats } from "./forums";
import { ensureProfile, rebuildMemberStats } from "./members";
import { rebuildTagCounts } from "./search";
import { attachToPost } from "./attachments";
import { checkSubmission, recordSubmission } from "./abuse";
import { excerpt, json, safeEscapeHtml, uniqueTableSlug } from "./utils";

export interface TopicInput {
  forumId: number;
  title: string;
  body: string;
  userId: number;
  slug?: string;
  topicType?: string;
  private?: boolean;
  solve?: boolean;
  status?: string;
  prefix?: string;
  tags?: string[];
  metaTitle?: string;
  metaDescription?: string;
  guestName?: string;
  guestEmail?: string;
  parentId?: number;
  attachmentIds?: number[];
  submissionIdentity?: string;
  submissionAction?: string;
}

export async function listTopics(options: {
  forumId?: number; forumIds?: number[]; status?: string; includePrivate?: boolean; includeSensitive?: boolean;
  search?: string; tag?: string; userId?: number; limit?: number; offset?: number; order?: string;
} = {}): Promise<{ items: any[]; total: number }> {
  const clauses: string[] = [];
  const values: any[] = [];
  const push = (sql: string, value: any) => { values.push(value); clauses.push(`t.${sql.replace("$?", `$${values.length}`)}`); };
  if (options.forumId) push("forum_id=$?", options.forumId);
  if (options.forumIds) {
    values.push(options.forumIds);
    clauses.push(`t.forum_id = ANY($${values.length}::int[])`);
  }
  if (options.status) push("status=$?", options.status);
  else clauses.push("t.status='approved'");
  if (!options.includePrivate) clauses.push("t.private=0");
  if (options.search) {
    values.push(`%${options.search}%`);
    clauses.push(`(t.title ILIKE $${values.length} OR t.id IN (SELECT topic_id FROM ry_assembly_posts WHERE body ILIKE $${values.length}))`);
  }
  const tag = String(options.tag || "").trim();
  if (tag) push("tags::jsonb ? $?", tag);
  if (options.userId) push("user_id=$?", options.userId);
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const total = Number((await getDb().one(`SELECT COUNT(*)::int AS count FROM ry_assembly_topics t ${where}`, ...values)).count || 0);
  const settings = await getAssemblySettings();
  const limit = Math.max(1, Math.min(200, options.limit || settings.topicsPerPage));
  const offset = Math.max(0, options.offset || 0);
  const order = options.order === "popular" ? "views DESC, last_post_at DESC" : options.order === "created" ? "created_at DESC" : "last_post_at DESC, id DESC";
  const rows = await getDb().many(
    `SELECT t.*, f.title AS forum_title, f.slug AS forum_slug FROM ry_assembly_topics t LEFT JOIN ry_assembly_forums f ON f.id=t.forum_id ${where} ORDER BY t.topic_type='sticky' DESC, ${order.split(", ").map((part) => `t.${part}`).join(", ")} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    ...values, limit, offset,
  );
  return { items: rows.map((row) => topicRow(row, !!options.includeSensitive, true)), total };
}

export async function getTopic(id: number, includeSensitive = false): Promise<any | null> {
  const row = await getDb().one(
    `SELECT t.*, f.title AS forum_title, f.slug AS forum_slug FROM ry_assembly_topics t LEFT JOIN ry_assembly_forums f ON f.id=t.forum_id WHERE t.id=$1`, id,
  );
  return row ? topicRow(row, includeSensitive) : null;
}

export async function getTopicBySlug(slug: string, includeSensitive = false): Promise<any | null> {
  const row = await getDb().one(
    `SELECT t.*, f.title AS forum_title, f.slug AS forum_slug FROM ry_assembly_topics t LEFT JOIN ry_assembly_forums f ON f.id=t.forum_id WHERE t.slug=$1`, slug,
  );
  return row ? topicRow(row, includeSensitive) : null;
}

export async function createTopic(input: TopicInput): Promise<any> {
  return withTransaction(async () => {
  const settings = await getAssemblySettings();
  const title = String(input.title || "").trim().slice(0, 250);
  const body = String(input.body || "").trim();
  if (title.length < settings.minTitleLength) throw new Error("Topic title is too short.");
  if (body.length < settings.minBodyLength) throw new Error("Topic body is too short.");
  if (input.submissionIdentity) await checkSubmission({
    identity: input.submissionIdentity, action: input.submissionAction || "create_topic",
    title, body, isGuest: input.userId === 0,
  });
  const slug = await uniqueTableSlug("ry_assembly_topics", input.slug || title);
  const status = input.status || (settings.moderation ? "pending" : "approved");
  const tags = uniqueTags(input.tags || []);
  const created = await getDb().one(
    `INSERT INTO ry_assembly_topics
      (forum_id,user_id,title,slug,created_at,updated_at,last_post_at,posts,meta_title,meta_description,topic_type,
       solved,private,status,prefix,tags,guest_name,guest_email)
     VALUES ($1,$2,$3,$4,$5,$5,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16) RETURNING *`,
    input.forumId, input.userId, title, slug, now(),
    0, input.metaTitle || title, input.metaDescription || excerpt(body),
    input.topicType || "normal", input.solve ? 1 : 0, input.private ? 1 : 0, status, input.prefix || "", JSON.stringify(tags),
    input.guestName || "", input.guestEmail || "",
  );
  const firstPost = await getDb().one(
    `INSERT INTO ry_assembly_posts
      (parent_id,forum_id,topic_id,user_id,title,body,created_at,updated_at,is_first_post,status,private,guest_name,guest_email,root)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$7,1,$8,$9,$10,$11,-1) RETURNING *`,
    input.parentId || 0, input.forumId, created.id, input.userId, title, safeEscapeHtml(body), now(), status,
    input.private ? 1 : 0, input.guestName || "", input.guestEmail || "",
  );
  await rebuildTopicStats(created.id);
  await attachToPost(Number(firstPost.id), input.attachmentIds, input.userId, input.forumId);
  await rebuildTagCounts();
  await rebuildForumStats(input.forumId);
  await ensureProfile(input.userId);
  await rebuildMemberStats(input.userId);
  if (input.submissionIdentity) await recordSubmission(input.submissionIdentity, input.submissionAction || "create_topic");
  return getTopic(created.id);
  });
}

export async function updateTopic(id: number, input: Partial<TopicInput>, editorId: number, canEditAny = false): Promise<any | null> {
  const topic = await getTopic(id);
  if (!topic) return null;
  if (!canEditAny && topic.user_id !== editorId) throw new Error("You cannot edit this topic.");
  const title = input.title !== undefined ? String(input.title).trim().slice(0, 250) : topic.title;
  const tags = input.tags !== undefined ? uniqueTags(input.tags) : uniqueTags(topic.tags);
  const topicType = input.topicType || topic.topic_type;
  const status = input.status || topic.status;
  const privateValue = input.private === undefined ? topic.private : input.private ? 1 : 0;
  await getDb().execute(
    `UPDATE ry_assembly_topics SET title=$2,slug=$3,topic_type=$4,solved=$5,closed=$6,private=$7,status=$8,prefix=$9,tags=$10::jsonb,
      meta_title=$11,meta_description=$12,updated_at=$13 WHERE id=$1`,
    id, title, input.slug || topic.slug, topicType, input.solve === undefined ? topic.solved : input.solve ? 1 : 0,
    topic.closed, privateValue, status,
    input.prefix ?? topic.prefix, JSON.stringify(tags), input.metaTitle ?? topic.meta_title, input.metaDescription ?? topic.meta_description, now(),
  );
  if (input.body !== undefined) {
    await getDb().execute("UPDATE ry_assembly_posts SET title=$2,body=$3,updated_at=$4 WHERE id=$1", topic.first_post_id, title, safeEscapeHtml(input.body), now());
    await addRevision(topic.first_post_id, editorId, input.body);
  } else if (title !== topic.title) {
    await getDb().execute("UPDATE ry_assembly_posts SET title=$2,updated_at=$3 WHERE id=$1", topic.first_post_id, title, now());
  }
  if (status !== topic.status) {
    await getDb().execute("UPDATE ry_assembly_posts SET status=$2,updated_at=$3 WHERE topic_id=$1", id, status, now());
    await getDb().execute("UPDATE ry_assembly_postmeta SET status=$2 WHERE topic_id=$1", id, status);
  }
  if (Boolean(privateValue) !== Boolean(topic.private)) {
    await getDb().execute("UPDATE ry_assembly_posts SET private=$2,updated_at=$3 WHERE topic_id=$1", id, privateValue, now());
    await getDb().execute("UPDATE ry_assembly_postmeta SET private=$2 WHERE topic_id=$1", id, privateValue);
  }
  await rebuildTopicStats(id);
  await rebuildTagCounts();
  await rebuildForumStats(topic.forum_id);
  if (status !== topic.status || topicType !== topic.topic_type) {
    await syncTopicSolved(id);
    await rebuildTopicMemberStats(id);
  }
  return getTopic(id);
}

export async function moveTopic(id: number, forumId: number): Promise<void> {
  const topic = await getTopic(id);
  if (!topic) throw new Error("Topic not found.");
  await getDb().execute("UPDATE ry_assembly_topics SET forum_id=$2,updated_at=$3 WHERE id=$1", id, forumId, now());
  await getDb().execute("UPDATE ry_assembly_posts SET forum_id=$2 WHERE topic_id=$1", id, forumId);
  await getDb().execute("UPDATE ry_assembly_postmeta SET forum_id=$2 WHERE topic_id=$1", id, forumId);
  await rebuildTopicStats(id);
  await rebuildTagCounts();
  await rebuildForumStats(topic.forum_id);
  await rebuildForumStats(forumId);
}

export async function mergeTopics(sourceId: number, targetId: number): Promise<void> {
  if (sourceId === targetId) throw new Error("Choose two different topics.");
  const target = await getTopic(targetId);
  const source = await getTopic(sourceId);
  if (!target || !source) throw new Error("Topic not found.");
  if (source.private && !target.private) throw new Error("A private topic cannot be merged into a public topic.");
  const memberIds = new Set([...await topicMemberIds(sourceId), ...await topicMemberIds(targetId)]);
  const tags = uniqueTags([...uniqueTags(target.tags), ...uniqueTags(source.tags)]);
  await getDb().execute("UPDATE ry_assembly_topics SET tags=$2::jsonb,updated_at=$3 WHERE id=$1", targetId, JSON.stringify(tags), now());
  await getDb().execute(
    "UPDATE ry_assembly_posts SET topic_id=$2,forum_id=$3,private=CASE WHEN private=1 OR $4=1 THEN 1 ELSE 0 END,is_first_post=0 WHERE topic_id=$1",
    sourceId, targetId, target.forum_id, target.private,
  );
  await getDb().execute(
    "UPDATE ry_assembly_postmeta SET topic_id=$2,forum_id=$3,private=CASE WHEN private=1 OR $4=1 THEN 1 ELSE 0 END WHERE topic_id=$1",
    sourceId, targetId, target.forum_id, target.private,
  );
  await getDb().execute("UPDATE ry_assembly_subscriptions SET item_id=$2 WHERE item_type='topic' AND item_id=$1", sourceId, targetId);
  await getDb().execute("DELETE FROM ry_assembly_topics WHERE id=$1", sourceId);
  await rebuildTopicStats(targetId);
  await syncTopicSolved(targetId);
  await rebuildTagCounts();
  await rebuildForumStats(target.forum_id);
  if (source.forum_id !== target.forum_id) await rebuildForumStats(source.forum_id);
  for (const memberId of memberIds) await rebuildMemberStats(memberId);
}

export async function deleteTopic(id: number, userId: number, canDeleteAny = false): Promise<void> {
  const topic = await getTopic(id);
  if (!topic) return;
  if (!canDeleteAny && topic.user_id !== userId) throw new Error("You cannot delete this topic.");
  const memberIds = new Set([...await topicMemberIds(id), ...await reactionMemberIdsForTopic(id)]);
  const mediaIds = (await getDb().many(
    "SELECT a.media_id FROM ry_assembly_post_attachments a JOIN ry_assembly_posts p ON p.id=a.post_id WHERE p.topic_id=$1", id,
  )).map((row) => Number(row.media_id));
  await getDb().execute("DELETE FROM ry_assembly_postmeta WHERE topic_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_post_attachments WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_revisions WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_bookmarks WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_reactions WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1)", id);
  await getDb().execute("DELETE FROM ry_assembly_posts WHERE topic_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_subscriptions WHERE item_type='topic' AND item_id=$1", id);
  await getDb().execute("DELETE FROM ry_assembly_topics WHERE id=$1", id);
  await rebuildTagCounts();
  await rebuildForumStats(topic.forum_id);
  for (const memberId of memberIds) await rebuildMemberStats(memberId);
  for (const mediaId of mediaIds) await deleteMedia(mediaId);
}

export async function rebuildTopicStats(id: number): Promise<void> {
  const stats = await getDb().one(
    `SELECT COUNT(*) FILTER (WHERE status='approved' AND is_first_post=0)::int AS posts,
      MAX(id) FILTER (WHERE is_first_post=1) AS first_post_id,
      MAX(created_at) FILTER (WHERE status='approved') AS last_post_at,
      COUNT(*) FILTER (WHERE status='approved' AND is_first_post=0 AND is_answer=1)::int AS answers
     FROM ry_assembly_posts WHERE topic_id=$1`, id,
  );
  await getDb().execute(
    "UPDATE ry_assembly_topics SET posts=$2,first_post_id=$3,last_post_at=COALESCE($4,last_post_at,created_at),answers=CASE WHEN topic_type='question' THEN $6 ELSE 0 END,updated_at=$5 WHERE id=$1",
    id, stats.posts || 0, stats.first_post_id || 0, stats.last_post_at || null, now(), stats.answers || 0,
  );
}

// Counts one view per signed-in visitor per hour so refreshes do not inflate the number.
// Guests retain the existing per-request counter behavior.
export async function recordView(id: number, viewerId = 0): Promise<void> {
  const timestamp = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(timestamp / 3_600);
  const userId = Math.trunc(Number(viewerId) || 0);
  if (userId > 0) {
    const seen = await getDb().one(
      "SELECT id FROM ry_assembly_visits WHERE topic_id=$1 AND user_id=$2 AND visited_at>=$3 LIMIT 1",
      id, userId, bucket * 3_600,
    );
    if (seen) return;
    await getDb().execute(
      "INSERT INTO ry_assembly_visits (user_id,ip,visited_at,forum_id,topic_id) VALUES ($1,'',$2,0,$3)",
      userId, timestamp, id,
    );
  }
  await getDb().execute("UPDATE ry_assembly_topics SET views=views+1 WHERE id=$1", id);
}

export async function setTopicFlag(id: number, flag: "closed" | "solved" | "private" | "status", value: any): Promise<void> {
  const topic = await getTopic(id);
  if (!topic) return;
  // The flag becomes part of the statement, so it is checked here rather than
  // trusting every caller to have done it: an unknown flag is refused instead
  // of reaching the query builder.
  const TOPIC_FLAGS = new Set(["closed", "solved", "private", "status"]);
  if (!TOPIC_FLAGS.has(String(flag))) throw new Error("Invalid topic flag");
  const column = flag === "status" ? "status" : flag;
  const normalized = flag === "status"
    ? String(value || "approved")
    : value === true || value === 1 || value === "1" || value === "true" ? 1 : 0;
  await getDb().execute(`UPDATE ry_assembly_topics SET ${column}=$2,updated_at=$3 WHERE id=$1`, id, normalized, now());
  if (flag === "private") {
    await getDb().execute("UPDATE ry_assembly_posts SET private=$2,updated_at=$3 WHERE topic_id=$1", id, normalized, now());
    await getDb().execute("UPDATE ry_assembly_postmeta SET private=$2 WHERE topic_id=$1", id, normalized);
  }
  if (flag === "status") {
    await getDb().execute("UPDATE ry_assembly_posts SET status=$2,updated_at=$3 WHERE topic_id=$1", id, normalized, now());
    await getDb().execute("UPDATE ry_assembly_postmeta SET status=$2 WHERE topic_id=$1", id, normalized);
  }
  await rebuildTopicStats(id);
  if (flag === "status") await syncTopicSolved(id);
  if (flag === "status" || flag === "private") await rebuildForumStats(topic.forum_id);
  if (flag === "status") await rebuildTopicMemberStats(id);
}

function uniqueTags(tags: unknown): string[] {
  const value = Array.isArray(tags) ? tags : json(tags, []);
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((tag) => String(tag || "").trim()).filter(Boolean))).slice(0, 10);
}

function topicRow(row: any, includeSensitive: boolean, withExcerpt = false): any {
  const result: any = { ...row, tags: uniqueTags(row.tags) };
  if (!includeSensitive) {
    delete result.guest_email;
    delete result.guestEmail;
  }
  if (withExcerpt) result.excerpt = excerpt(row.meta_description || "", 180);
  return result;
}

async function topicMemberIds(topicId: number): Promise<number[]> {
  const rows = await getDb().many(
    `SELECT user_id FROM (
       SELECT user_id FROM ry_assembly_posts WHERE topic_id=$1
       UNION
       SELECT user_id FROM ry_assembly_topics WHERE id=$1
     ) AS authors WHERE user_id<>0`, topicId,
  );
  return rows.map((row) => Number(row.user_id));
}

async function reactionMemberIdsForTopic(topicId: number): Promise<number[]> {
  const rows = await getDb().many(
    `SELECT user_id FROM ry_assembly_reactions
      WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1) AND user_id<>0
     UNION
     SELECT post_user_id AS user_id FROM ry_assembly_reactions
      WHERE post_id IN (SELECT id FROM ry_assembly_posts WHERE topic_id=$1) AND post_user_id<>0`, topicId,
  );
  return rows.map((row) => Number(row.user_id));
}

async function rebuildTopicMemberStats(topicId: number): Promise<void> {
  for (const memberId of await topicMemberIds(topicId)) await rebuildMemberStats(memberId);
}

async function syncTopicSolved(topicId: number): Promise<void> {
  const stats = await getDb().one(
    `SELECT COUNT(*) FILTER (WHERE status='approved' AND is_first_post=0 AND is_answer=1)::int AS answers
     FROM ry_assembly_posts WHERE topic_id=$1`, topicId,
  );
  await getDb().execute(
    "UPDATE ry_assembly_topics SET solved=CASE WHEN topic_type='question' THEN $2 ELSE 0 END,updated_at=$3 WHERE id=$1",
    topicId, stats.answers > 0 ? 1 : 0, now(),
  );
}

async function addRevision(postId: number, userId: number, body: string): Promise<void> {
  const settings = await getAssemblySettings();
  if (!settings.revisions) return;
  await getDb().execute(
    "INSERT INTO ry_assembly_revisions (user_id,post_id,body,version,created_at) VALUES ($1,$2,$3,(SELECT COALESCE(MAX(version),0)+1 FROM ry_assembly_revisions WHERE post_id=$2),$4)",
    userId, postId, safeEscapeHtml(body), now(),
  );
}

