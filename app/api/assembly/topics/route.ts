import { ok, fail, readBody } from "@/lib/api";
import { createHash } from "node:crypto";
import { getClientIp } from "@/lib/access/ip";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { viewerFromUser, forumCan, groupCan, type AssemblyViewer } from "@/lib/assembly/permissions";
import { getForum } from "@/lib/assembly/forums";
import { accessibleForumIds, canAccessPost, canAccessTopic, moderatableForumIds } from "@/lib/assembly/access";
import { createTopic, listTopics, updateTopic, moveTopic, mergeTopics, deleteTopic, setTopicFlag, recordView, getTopic } from "@/lib/assembly/topics";
import { listPosts, createPost, updatePost, deletePost, setPostStatus, markAnswer, listRevisions } from "@/lib/assembly/posts";
import { recordActivity, queueEmail } from "@/lib/assembly/activity";
import { replacePostAttachments } from "@/lib/assembly/attachments";
import { subscriptionRecipients, reactionCounts, toggleReaction, toggleBookmark, toggleSubscription, isSubscribed, toggleFollow } from "@/lib/assembly/engagement";
import { followRecipientIds, logModeration } from "@/lib/assembly/abuse";
import { AssemblyPrefixValidationError, resolveTopicPrefix } from "@/lib/assembly/prefixes";
import { notificationRecipients } from "@/lib/assembly/mentions";
import { getAssemblySettings } from "@/lib/assembly/settings";
import { getDb } from "@/lib/db";
import { absoluteUrl, resolveOrigin } from "@/lib/seo";
import { notifySubsystemSmsAsync } from "@/lib/sms/subsystem-hooks";

// Non-numeric or missing ids must be rejected by the lookup, not bound as NaN.
function intOrZero(value: unknown): number {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : 0;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { viewer, user } = await assemblyViewer();
  const url = new URL(req.url);
  const topicId = Number(url.searchParams.get("topicId")) || 0;
  if (topicId) {
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", topicId);
    if (!topic) return fail("Topic not found", 404);
    const forum = await getForum(topic.forum_id);
    const canModerate = await groupCan(viewer, "moderate_content") && await forumCan(viewer, forum, "moderate");
    if (!forum || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    await recordView(topicId, viewer.id);
    const posts = await listPosts({
      topicId, includePrivate: canModerate, includeUnapproved: canModerate, viewerId: viewer.id || undefined,
    });
    return ok({
      topic: publicTopic(topic),
      forum: { id: forum.id, title: forum.title, slug: forum.slug, description: forum.description, status: forum.status, layout: forum.layout },
      posts: posts.items.map(publicPost),
      subscribed: user ? await isSubscribed("topic", topicId, user.id) : false,
      reactions: Object.fromEntries(await Promise.all(posts.items.map(async (post) => [post.id, await reactionCounts(post.id)]))),
      canEdit: !!user && await forumCan(viewer, forum, user.id === topic.user_id ? "edit_own_topic" : "edit_topic"),
    });
  }
  const forumId = Number(url.searchParams.get("forumId")) || undefined;
  const tag = url.searchParams.get("tag") || undefined;
  const search = url.searchParams.get("q") || undefined;
  const status = url.searchParams.get("status") || undefined;
  const canModerate = await groupCan(viewer, "moderate_content");
  const forumIds = canModerate ? await moderatableForumIds(viewer) : await accessibleForumIds(viewer);
  if (forumId && !forumIds.includes(forumId)) return fail("Forbidden", 403);
  const result = await listTopics({
    forumId, forumIds, tag, search, status,
    includePrivate: canModerate,
    limit: Number(url.searchParams.get("limit")) || undefined,
    offset: Number(url.searchParams.get("offset")) || undefined,
    order: url.searchParams.get("order") || undefined,
  });
  return ok({ ...result, items: result.items.map(publicTopic) });
}

export async function POST(req: Request) {
  const { viewer, user } = await assemblyViewer();
  const body = await readBody(req);
  const action = String(body.action || "create-topic");
  const settings = await getAssemblySettings();
  if (!settings.enabled) return fail("The assembly is currently unavailable.", 503);

  if (action === "create-topic") {
    if (!user && !settings.guestPosting) return fail("Unauthorized", 401);
    const guestName = String(body.guestName || "").trim().slice(0, 120);
    const guestEmail = String(body.guestEmail || "").trim().slice(0, 254);
    if (!user && !guestName) return fail("Please provide a name", 400);
    if (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) return fail("Please provide a valid email", 400);
    const forum = await getForum(intOrZero(body.forumId));
    if (!forum) return fail("Forum not found", 404);
    if (forum.status !== "active" && viewer.role !== "administrator") return fail("Forum not found", 404);
    if (!(await forumCan(viewer, forum, "create_topic"))) return fail("Forbidden", 403);
    const canModerate = await groupCan(viewer, "moderate_content");
    const topicType = body.topicType === "question" ? "question" : "normal";
    const canTag = await forumCan(viewer, forum, "tag");
    const submissionIdentity = await submissionIdentityFor(user, guestEmail || guestName);
    let prefix = "";
    try {
      prefix = await resolveTopicPrefix(viewer, forum.id, {
        id: body.prefixId, slug: body.prefixSlug || body.prefix, label: typeof body.prefix === "string" && !body.prefixSlug ? "" : body.prefix,
      });
    } catch (error) {
      if (error instanceof AssemblyPrefixValidationError) return fail(error.message, error.message === "Forbidden" ? 403 : 400);
      throw error;
    }
    let topic: any;
    try {
      topic = await createTopic({
        forumId: forum.id, title: String(body.title || ""), body: String(body.body || ""),
      userId: user?.id || 0, slug: canModerate ? body.slug : undefined, topicType, prefix,
      private: !!body.private && !!user && await groupCan(viewer, "use_private"),
      tags: canTag && Array.isArray(body.tags) ? body.tags : [],
      attachmentIds: user && await forumCan(viewer, forum, "attach") ? body.attachmentIds : [],
      metaTitle: body.metaTitle, metaDescription: body.metaDescription,
      guestName: user ? "" : guestName, guestEmail: user ? "" : guestEmail,
      submissionIdentity,
    });
    } catch (error) {
      return creationFailure(error);
    }
    await recordActivity({
      type: "new_topic", itemId: topic.id, itemType: "topic", userId: user?.id || 0,
      content: topic.title, permalink: `/assembly/t/${topic.slug}`,
    });
    if (user && settings.mentions && settings.sendMentions) {
      await notifyMentions(String(body.body || ""), user.id, topic.id, topic.title, `/assembly/t/${topic.slug}`);
    }
    if (user) {
      const recipients = (await followRecipientIds(user.id, user.id)).map((userId) => ({ userId, email: "" }));
      if (settings.subscriptions && settings.sendSubscriptions) recipients.push(...await subscriptionRecipients("forum", forum.id, user.id));
      await notifyRecipients(recipients, topic, "followed_topic", `/assembly/t/${topic.slug}`, settings.subscriptions && settings.sendSubscriptions, undefined, user.id);
    }
    return ok(publicTopic(topic), 201);
  }

  if (!user) return fail("Unauthorized", 401);

  if (action === "reply") {
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", intOrZero(body.topicId));
    if (!topic) return fail("Topic not found", 404);
    const forum = await getForum(topic.forum_id);
    const canModerate = await groupCan(viewer, "moderate_content");
    if (!forum || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    if (!(await forumCan(viewer, forum, topic.user_id === user.id ? "create_own_reply" : "create_reply"))) return fail("Forbidden", 403);
    let post: any;
    try {
      post = await createPost({
        topicId: topic.id, body: String(body.body || ""), userId: user.id, parentId: intOrZero(body.parentId) || 0,
        private: Number(topic.private) === 1 || (!!body.private && await groupCan(viewer, "use_private")),
        attachmentIds: await forumCan(viewer, forum, "attach") ? body.attachmentIds : [],
        submissionIdentity: await submissionIdentityFor(user),
      });
    } catch (error) {
      return creationFailure(error);
    }
    const origin = await resolveOrigin();
    const permalink = `/assembly/t/${topic.slug}#post-${post.id}`;
    await recordActivity({
      type: "new_reply", itemId: post.id, itemType: "post", userId: user.id,
      content: topic.title, permalink,
    });
    if (settings.subscriptions && settings.sendSubscriptions) {
      const recipients = await subscriptionRecipients("topic", topic.id, user.id);
      recipients.push(...(await followRecipientIds(user.id, user.id)).map((userId) => ({ userId, email: "" })));
      await notifyRecipients(recipients, topic, "followed_reply", permalink, true, undefined, user.id);
    } else {
      const recipients = (await followRecipientIds(user.id, user.id)).map((userId) => ({ userId, email: "" }));
      await notifyRecipients(recipients, topic, "followed_reply", permalink, false, undefined, user.id);
    }
    if (settings.mentions && settings.sendMentions) await notifyMentions(String(body.body || ""), user.id, topic.id, topic.title, permalink, origin);
    return ok(publicPost(post), 201);
  }

  if (action === "edit-topic") {
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", intOrZero(body.id));
    if (!topic) return fail("Topic not found", 404);
    const forum = await getForum(topic.forum_id);
    const canAny = !!forum && await forumCan(viewer, forum, "edit_topic");
    const canOwn = !!forum && topic.user_id === user.id && await forumCan(viewer, forum, "edit_own_topic");
    if (!forum || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    if (!canAny && !canOwn) return fail("Forbidden", 403);
    if (!canAny && !withinWindow(topic.updated_at, settings.editWindowMinutes)) return fail("The edit window has expired", 403);
    const patch: Record<string, any> = {};
    for (const key of ["title", "body", "metaTitle", "metaDescription"]) {
      if (body[key] !== undefined) patch[key] = body[key];
    }
    if (body.topicType !== undefined) patch.topicType = canAny ? body.topicType : body.topicType === "question" ? "question" : "normal";
    if (body.tags !== undefined && (canAny || (!!forum && await forumCan(viewer, forum, "tag")))) patch.tags = Array.isArray(body.tags) ? body.tags : [];
    if (body.prefix !== undefined || body.prefixId !== undefined || body.prefixSlug !== undefined) {
      try {
        patch.prefix = await resolveTopicPrefix(viewer, topic.forum_id, {
          id: body.prefixId, slug: body.prefixSlug || body.prefix, label: typeof body.prefix === "string" && !body.prefixSlug ? "" : body.prefix,
        });
      } catch (error) {
        if (error instanceof AssemblyPrefixValidationError) return fail(error.message, error.message === "Forbidden" ? 403 : 400);
        throw error;
      }
    }
    if (canAny) {
      for (const key of ["slug", "private", "status", "solve"]) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
    }
    const updated = await updateTopic(topic.id, patch, user.id, canAny);
    if (canAny) await logModeration({ actorId: user.id, action: "topic_edited", itemType: "topic", itemId: topic.id });
    return ok(publicTopic(updated));
  }
  if (action === "delete-topic") {
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", intOrZero(body.id));
    if (!topic) return fail("Topic not found", 404);
    const forum = await getForum(topic.forum_id);
    const canAny = !!forum && await forumCan(viewer, forum, "delete_topic");
    const canOwn = !!forum && topic.user_id === user.id && await forumCan(viewer, forum, "delete_own_topic");
    if (!forum || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    if (!canAny && !canOwn) return fail("Forbidden", 403);
    if (!canAny && !withinWindow(topic.updated_at, settings.deleteWindowMinutes)) return fail("The delete window has expired", 403);
    await deleteTopic(topic.id, user.id, canAny);
    await logModeration({ actorId: user.id, action: "topic_deleted", itemType: "topic", itemId: topic.id });
    return ok({ deleted: true });
  }
  if (action === "move-topic") {
    const source = await getTopic(intOrZero(body.id));
    if (!source) return fail("Topic not found", 404);
    const sourceForum = await getForum(source.forum_id);
    const target = await getForum(intOrZero(body.forumId));
    if (!sourceForum || !target || target.status !== "active") return fail("Forum not found", 404);
    if (!(await groupCan(viewer, "moderate_content")) || !(await forumCan(viewer, sourceForum, "moderate")) || !(await forumCan(viewer, target, "moderate")) || !(await canAccessTopic(viewer, source))) return fail("Forbidden", 403);
    await moveTopic(source.id, target.id);
    await logModeration({ actorId: user.id, action: "topic_moved", itemType: "topic", itemId: source.id, details: JSON.stringify({ forumId: target.id }) });
    return ok({ moved: true });
  }
  if (action === "merge-topics") {
    const source = await getTopic(intOrZero(body.sourceId));
    const target = await getTopic(intOrZero(body.targetId));
    if (!source || !target) return fail("Topic not found", 404);
    const sourceForum = await getForum(source.forum_id);
    const targetForum = await getForum(target.forum_id);
    if (!sourceForum || !targetForum || !(await groupCan(viewer, "moderate_content")) || !(await forumCan(viewer, sourceForum, "moderate")) || !(await forumCan(viewer, targetForum, "moderate")) || !(await canAccessTopic(viewer, source)) || !(await canAccessTopic(viewer, target))) return fail("Forbidden", 403);
    await mergeTopics(source.id, target.id);
    await logModeration({ actorId: user.id, action: "topics_merged", itemType: "topic", itemId: target.id, details: JSON.stringify({ sourceId: source.id }) });
    return ok({ merged: true });
  }
  if (action === "topic-flag") {
    const topic = await getTopic(intOrZero(body.id));
    if (!topic) return fail("Topic not found", 404);
    const forum = await getForum(topic.forum_id);
    if (!forum || !(await groupCan(viewer, "moderate_content")) || !(await forumCan(viewer, forum, "moderate")) || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    const flag = String(body.flag || "closed");
    if (!["closed", "solved", "private", "status"].includes(flag)) return fail("Invalid flag", 400);
    const value = flag === "status"
      ? ["approved", "pending", "spam"].includes(String(body.value)) ? String(body.value) : null
      : body.value ? 1 : 0;
    if (value === null) return fail("Invalid status", 400);
    await setTopicFlag(topic.id, flag as any, value);
    await logModeration({ actorId: user.id, action: `topic_${flag}_changed`, itemType: "topic", itemId: topic.id, details: JSON.stringify({ value }) });
    return ok({ updated: true });
  }
  if (action === "view") {
    const topic = await getTopic(intOrZero(body.topicId));
    if (!topic) return fail("Topic not found", 404);
    const forum = await getForum(topic.forum_id);
    const canModerate = await groupCan(viewer, "moderate_content");
    if (!forum || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    await recordView(topic.id, viewer.id);
    return ok({ recorded: true });
  }
  if (action === "edit-post" || action === "delete-post") {
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", intOrZero(body.id));
    if (!post) return fail("Reply not found", 404);
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", post.topic_id);
    const forum = topic ? await getForum(topic.forum_id) : null;
    const capability = action === "edit-post" ? "edit_reply" : "delete_reply";
    const canAny = !!forum && await forumCan(viewer, forum, capability);
    const canOwn = !!forum && post.user_id === user.id && await forumCan(viewer, forum, action === "edit-post" ? "edit_own_reply" : "delete_own_reply");
    if (!forum || !(await canAccessPost(viewer, post))) return fail("Forbidden", 403);
    if (!canAny && !canOwn) return fail("Forbidden", 403);
    if (!canAny && !withinWindow(post.updated_at, action === "edit-post" ? settings.editWindowMinutes : settings.deleteWindowMinutes)) return fail("The action window has expired", 403);
    if (action === "edit-post") {
      const updated = await updatePost(post.id, String(body.body || ""), user.id, canAny);
      if (canAny) await logModeration({ actorId: user.id, action: "post_edited", itemType: "post", itemId: post.id });
      return ok(publicPost(updated));
    }
    await deletePost(post.id, user.id, canAny);
    await logModeration({ actorId: user.id, action: "post_deleted", itemType: "post", itemId: post.id });
    return ok({ deleted: true });
  }
  if (action === "replace-attachments") {
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", intOrZero(body.id));
    if (!post) return fail("Reply not found", 404);
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", post.topic_id);
    const forum = topic ? await getForum(topic.forum_id) : null;
    if (!forum || !(await canAccessPost(viewer, post)) || !(await forumCan(viewer, forum, "attach"))) return fail("Forbidden", 403);
    const canAny = await groupCan(viewer, "moderate_content") && await forumCan(viewer, forum, "moderate");
    const canOwn = post.user_id === user.id && await forumCan(viewer, forum, "edit_own_reply");
    if (!canAny && !canOwn) return fail("Forbidden", 403);
    await replacePostAttachments(post.id, body.attachmentIds, user.id, post.forum_id);
    if (canAny) await logModeration({ actorId: user.id, action: "post_attachments_replaced", itemType: "post", itemId: post.id });
    return ok({ updated: true });
  }
  if (action === "post-status") {
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", intOrZero(body.id));
    if (!post) return fail("Reply not found", 404);
    const topic = await getTopic(post.topic_id);
    const forum = topic ? await getForum(topic.forum_id) : null;
    if (!forum || !(await groupCan(viewer, "moderate_content")) || !(await forumCan(viewer, forum, "moderate")) || !(await canAccessPost(viewer, post))) return fail("Forbidden", 403);
    const status = String(body.status || "approved");
    if (!["approved", "pending", "spam"].includes(status)) return fail("Invalid status", 400);
    await setPostStatus(post.id, status);
    await logModeration({ actorId: user.id, action: "post_status_changed", itemType: "post", itemId: post.id, details: JSON.stringify({ status }) });
    return ok({ updated: true });
  }
  if (action === "answer") {
    const topicId = intOrZero(body.topicId);
    const target = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1 AND topic_id=$2", intOrZero(body.id), topicId);
    if (!target) return fail("Reply not found", 404);
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", topicId);
    if (!topic || !(await canAccessPost(viewer, target))) return fail("Forbidden", 403);
    const forum = topic ? await getForum(topic.forum_id) : null;
    const isModerator = !!forum && await groupCan(viewer, "moderate_content") && await forumCan(viewer, forum, "moderate");
    if (!topic || topic.topic_type !== "question" || target.is_first_post || target.status !== "approved") return fail("Invalid answer", 400);
    if (!isModerator && topic.user_id !== user.id) return fail("Forbidden", 403);
    await markAnswer(intOrZero(body.id), topicId);
    if (target.user_id && target.user_id !== user.id) {
      await recordActivity({ type: "best_answer", itemId: intOrZero(body.id), itemType: "post", userId: target.user_id, content: "Best answer", permalink: `/assembly/t/${topic.slug}#post-${target.id}` });
    }
    return ok({ solved: true });
  }
  if (action === "react") {
    if (!settings.reactions) return fail("Reactions are disabled", 403);
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", intOrZero(body.postId));
    if (!post) return fail("Reply not found", 404);
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", post.topic_id);
    const forum = topic ? await getForum(topic.forum_id) : null;
    const canModerate = await groupCan(viewer, "moderate_content");
    if (!topic || !forum || !(await forumCan(viewer, forum, "react")) || !(await canAccessPost(viewer, post))) return fail("Forbidden", 403);
    if (post.status !== "approved" && post.user_id !== user.id && !canModerate) return fail("Forbidden", 403);
    const reaction = ["like", "love", "useful"].includes(String(body.reaction)) ? String(body.reaction) : "like";
    const result = await toggleReaction(user.id, post.id, reaction, "up");
    if (post.user_id !== user.id && result.active) {
      await recordActivity({ type: "new_reaction", itemId: post.id, itemType: "post", userId: post.user_id, content: reaction, permalink: `/assembly/t/${topic.slug}#post-${post.id}` });
    }
    return ok(result);
  }
  if (action === "bookmark") {
    if (!settings.bookmarks) return fail("Bookmarks are disabled", 403);
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", intOrZero(body.postId));
    if (!post) return fail("Reply not found", 404);
    const topic = await getDb().one("SELECT * FROM ry_assembly_topics WHERE id=$1", post.topic_id);
    const forum = topic ? await getForum(topic.forum_id) : null;
    const canModerate = await groupCan(viewer, "moderate_content");
    if (!(await canAccessPost(viewer, post))) return fail("Forbidden", 403);
    return ok(await toggleBookmark(user.id, post.id));
  }
  if (action === "follow") {
    const target = await getDb().one("SELECT id FROM users WHERE id=$1", intOrZero(body.userId));
    if (!target) return fail("Member not found", 404);
    return ok(await toggleFollow(user.id, intOrZero(body.userId)));
  }
  if (action === "subscribe") {
    if (!settings.subscriptions) return fail("Subscriptions are disabled", 403);
    const itemType = String(body.itemType || "topic");
    const itemId = intOrZero(body.itemId);
    if (itemType === "topic") {
      const topic = await getTopic(itemId);
      if (!topic) return fail("Topic not found", 404);
      const forum = await getForum(topic.forum_id);
      const canModerate = await groupCan(viewer, "moderate_content");
      if (!forum || !(await forumCan(viewer, forum, "subscribe")) || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    } else if (itemType === "forum") {
      const forum = await getForum(itemId);
      if (!forum || forum.status !== "active" || !(await forumCan(viewer, forum, "subscribe"))) return fail("Forbidden", 403);
    } else return fail("Invalid subscription", 400);
    return ok(await toggleSubscription(itemType, itemId, user.id, user.email || ""));
  }
  if (action === "revisions") {
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", intOrZero(body.postId));
    if (!post) return fail("Reply not found", 404);
    const topic = await getTopic(post.topic_id);
    const forum = topic ? await getForum(topic.forum_id) : null;
    const canViewAny = !!forum && await groupCan(viewer, "moderate_content") && await forumCan(viewer, forum, "moderate");
    if (!(await canAccessPost(viewer, post)) || (post.user_id !== user.id && !canViewAny)) return fail("Forbidden", 403);
    return ok(await listRevisions(post.id, user.id, canViewAny));
  }
  return fail("Unknown action", 400);
}

async function submissionIdentityFor(user: { id: number } | null, fallback = ""): Promise<string> {
  const client = user ? `member:${user.id}` : `guest:${await getClientIp() || String(fallback || "anonymous").trim().toLowerCase()}`;
  return createHash("sha256").update(client).digest("hex");
}

function creationFailure(error: unknown): Response {
  const message = error instanceof Error ? error.message : "";
  if (message) return fail(message, 400);
  return fail("Unable to save this submission.", 500);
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

function withinWindow(value: string, minutes: number): boolean {
  const timestamp = Date.parse(String(value || ""));
  return Number.isFinite(timestamp) && Date.now() - timestamp <= Math.max(0, minutes) * 60_000;
}

async function notifyMentions(body: string, authorId: number, topicId: number, topicTitle: string, permalink: string, origin?: string) {
  const recipients = await notificationRecipients(body, authorId);
  const topic = await getTopic(topicId);
  if (topic) await notifyRecipients(recipients.map((userId) => ({ userId, email: "" })), topic, "mention", permalink, true, origin, authorId);
}

async function notifyRecipients(
  recipients: Array<{ userId: number; email: string }>,
  topic: any,
  type: string,
  permalink: string,
  sendEmail: boolean,
  origin?: string,
  actorId?: number,
) {
  const seen = new Set<string>();
  const smsSeen = new Set<number>();
  const SMS_FANOUT_CAP = 5;
  let smsCount = 0;
  const smsTitle = type === "mention" ? "You were mentioned" : type === "followed_reply" ? "New reply" : "New discussion";
  const smsBody = `Topic: ${String(topic?.title || "").slice(0, 120)}`;
  for (const recipient of recipients) {
    const row = recipient.userId > 0
      ? await getDb().one("SELECT id,email,role FROM users WHERE id=$1", recipient.userId)
      : null;
    const email = String(row?.email || recipient.email || "").trim();
    const key = recipient.userId > 0 ? `user:${recipient.userId}` : `email:${email.toLowerCase()}`;
    if (recipient.userId > 0 && recipient.userId !== actorId && smsCount < SMS_FANOUT_CAP && !smsSeen.has(recipient.userId)) {
      const smsViewer = row ? viewerFromUser(row as any) : viewerFromUser(null);
      if (row && (await canAccessTopic(smsViewer, topic))) {
        smsSeen.add(recipient.userId);
        smsCount += 1;
        notifySubsystemSmsAsync({
          subsystem: "assembly",
          userId: recipient.userId,
          title: smsTitle,
          body: smsBody,
          eventKey: type,
        });
      }
    }
    if (!email || seen.has(key)) continue;
    const recipientViewer = row ? viewerFromUser(row as any) : viewerFromUser(null);
    if (!(await canAccessTopic(recipientViewer, topic))) continue;
    seen.add(key);
    if (recipient.userId > 0) {
      await recordActivity({ type, itemId: topic.id, itemType: "topic", userId: recipient.userId, content: topic.title, permalink });
    }
    if (sendEmail && (await getAssemblySettings()).emailQueue) {
      const subject = type === "mention"
        ? `You were mentioned in "${topic.title}"`
        : `${type === "followed_reply" ? "New reply" : "New discussion"}: ${topic.title}`;
      await queueEmail(email, subject, absoluteUrl(origin || await resolveOrigin(), permalink), type, topic.id);
    }
  }
}
