import type { User } from "@/lib/types";
import { getForum, listForums } from "./forums";
import { forumCan, groupCan, type AssemblyViewer } from "./permissions";

export async function accessibleForumIds(viewer: AssemblyViewer, includeInactive = false): Promise<number[]> {
  const forums = await listForums({ viewer, includeInactive });
  return forums.map((forum) => Number(forum.id));
}

export async function moderatableForumIds(viewer: AssemblyViewer): Promise<number[]> {
  const forums = await listForums({ viewer, includeInactive: viewer.role === "administrator" });
  const ids: number[] = [];
  for (const forum of forums) if (await forumCan(viewer, forum, "moderate")) ids.push(Number(forum.id));
  return ids;
}

export async function canAccessTopic(viewer: AssemblyViewer, topic: any): Promise<boolean> {
  if (!topic) return false;
  const forum = await getForum(Number(topic.forum_id));
  if (!forum) return false;
  if (forum.status !== "active" && viewer.role !== "administrator") return false;
  if (!(await forumCan(viewer, forum, "view"))) return false;
  const owner = !!viewer.id && Number(topic.user_id) === viewer.id;
  const forumModerator = await forumCan(viewer, forum, "moderate");
  const groupModerator = await groupCan(viewer, "moderate_content");
  if (topic.private && !owner && !forumModerator && !(await forumCan(viewer, forum, "view_private"))) return false;
  if (topic.status !== "approved" && !owner && !(forumModerator && groupModerator)) return false;
  return true;
}

export async function canAccessPost(viewer: AssemblyViewer, post: any): Promise<boolean> {
  if (!post) return false;
  const topic = await (await import("./topics")).getTopic(Number(post.topic_id));
  if (!(await canAccessTopic(viewer, topic))) return false;
  const owner = !!viewer.id && Number(post.user_id) === viewer.id;
  const topicForum = topic ? await getForum(Number(topic.forum_id)) : null;
  const forumModerator = !!topicForum && await forumCan(viewer, topicForum, "moderate");
  const groupModerator = await groupCan(viewer, "moderate_content");
  if (post.status !== "approved" && !owner && !(forumModerator && groupModerator)) return false;
  if (post.private && !owner && !(forumModerator && groupModerator)) return false;
  return true;
}

export function topicOwner(viewer: AssemblyViewer, user: User | null, topic: any): boolean {
  return !!user && Number(topic?.user_id) === Number(user.id);
}
