import type { Metadata } from "next";
import { buildMetadata, resolveOrigin, absoluteUrl } from "@/lib/seo";
import { getForumBySlug } from "@/lib/assembly/forums";
import { getTopicBySlug } from "@/lib/assembly/topics";
import { currentUser } from "@/lib/auth";
import { forumCan, viewerFromUser } from "@/lib/assembly/permissions";
import { canAccessTopic } from "@/lib/assembly/access";

export async function assemblyForumMetadata(slug: string): Promise<Metadata> {
  const forum = await getForumBySlug(decodeURIComponent(slug));
  if (!forum) return { title: "Not found", robots: { index: false, follow: false } };
  const viewer = viewerFromUser(await currentUser());
  if (forum.status !== "active" && viewer.role !== "administrator") return { title: "Not found", robots: { index: false, follow: false } };
  if (!(await forumCan(viewer, forum, "view"))) return { title: "Not found", robots: { index: false, follow: false } };
  const origin = await resolveOrigin();
  return buildMetadata({
    title: forum.meta_title || forum.title,
    description: forum.meta_description || forum.description || undefined,
    canonicalPath: `/assembly/f/${forum.slug}`,
    noindex: forum.status !== "active",
  }, origin);
}

export async function assemblyTopicMetadata(slug: string): Promise<Metadata> {
  const topic = await getTopicBySlug(decodeURIComponent(slug));
  if (!topic) return { title: "Not found", robots: { index: false, follow: false } };
  const viewer = viewerFromUser(await currentUser());
  if (!(await canAccessTopic(viewer, topic))) return { title: "Not found", robots: { index: false, follow: false } };
  const origin = await resolveOrigin();
  return buildMetadata({
    title: topic.meta_title || topic.title,
    description: topic.meta_description || undefined,
    canonicalPath: `/assembly/t/${topic.slug}`,
    noindex: topic.status !== "approved" || !!topic.private,
  }, origin);
}

export async function assemblyDiscussionJsonLd(slug: string): Promise<string | null> {
  const topic = await getTopicBySlug(decodeURIComponent(slug));
  if (!topic) return null;
  const viewer = viewerFromUser(await currentUser());
  if (Number(topic.status) !== 0 && String(topic.status) !== "approved") return null;
  if (topic.private || !(await canAccessTopic(viewer, topic))) return null;
  const origin = await resolveOrigin();
  const data = {
    "@context": "https://schema.org",
    "@type": "DiscussionForumPosting",
    headline: topic.title,
    datePublished: new Date(topic.created_at).toISOString(),
    dateModified: new Date(topic.updated_at || topic.created_at).toISOString(),
    url: absoluteUrl(origin, `/assembly/t/${topic.slug}`),
    interactionStatistic: {
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/CommentAction",
      userInteractionCount: Number(topic.posts || 0),
    },
  };
  return JSON.stringify(data);
}
