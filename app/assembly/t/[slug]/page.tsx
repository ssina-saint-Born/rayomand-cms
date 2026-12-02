import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslator } from "@/lib/i18n-server";
import { getTopicBySlug, recordView } from "@/lib/assembly/topics";
import { getForum } from "@/lib/assembly/forums";
import { currentUser } from "@/lib/auth";
import { viewerFromUser, forumCan, groupCan } from "@/lib/assembly/permissions";
import { canAccessTopic } from "@/lib/assembly/access";
import { listPosts } from "@/lib/assembly/posts";
import { reactionCounts, isSubscribed } from "@/lib/assembly/engagement";
import { formatDate } from "@/lib/format";
import ReplyComposer from "@/components/assembly/ReplyComposer";
import DiscussionView from "@/components/assembly/DiscussionView";
import TopicSubscription from "@/components/assembly/TopicSubscription";
import TopicActions from "@/components/assembly/TopicActions";
import ReportButton from "@/components/assembly/ReportButton";
import { getAssemblySettings } from "@/lib/assembly/settings";
import JsonLd from "@/components/seo/JsonLd";
import type { Metadata } from "next";
import { assemblyTopicMetadata, assemblyDiscussionJsonLd } from "@/lib/assembly/seo";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  return assemblyTopicMetadata(slug);
}

export default async function TopicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const topic = await getTopicBySlug(decodeURIComponent(slug));
  if (!topic) notFound();
  const tr = getTranslator();
  const user = await currentUser();
  const viewer = viewerFromUser(user);
  const forum = await getForum(topic.forum_id);
  if (!forum || !(await canAccessTopic(viewer, topic))) notFound();
  const canModerate = await groupCan(viewer, "moderate_content") && await forumCan(viewer, forum, "moderate");
  await recordView(topic.id, viewer.id);
  const posts = await listPosts({
    topicId: topic.id, limit: 200,
    includePrivate: canModerate, includeUnapproved: canModerate, viewerId: viewer.id || undefined,
  });
  const settings = await getAssemblySettings();
  const canReply = !!user && !topic.closed && await forumCan(viewer, forum, topic.user_id === user.id ? "create_own_reply" : "create_reply");
  const canReact = !!user && settings.reactions && await forumCan(viewer, forum, "react");
  const canAnswer = !!user && topic.topic_type === "question" && !topic.solved && (user.id === topic.user_id || canModerate);
  const canEdit = !!user && await forumCan(viewer, forum, user.id === topic.user_id ? "edit_own_topic" : "edit_topic");
  const canAttach = !!user && await forumCan(viewer, forum, "attach");
  const canPrivate = !!user && Number(topic.private) !== 1 && await groupCan(viewer, "use_private");
  const firstPost = posts.items.find((post) => post.is_first_post);
  const reactions = Object.fromEntries(await Promise.all(posts.items.map(async (post) => [post.id, await reactionCounts(post.id)])));
  const jsonLd = await assemblyDiscussionJsonLd(slug);
  return (
    <div data-testid="assembly-topic">
      {jsonLd ? <JsonLd data={JSON.parse(jsonLd)} /> : null}
      <nav className="ry-assembly-breadcrumb">
        <Link href="/assembly">{tr("Forums")}</Link> / <Link href={`/assembly/f/${forum.slug}`}>{forum.title}</Link> / {topic.title}
      </nav>
      <article className="ry-assembly-intro">
        <h1>{topic.title}</h1>
        <div className="ry-assembly-meta">
          <span>{topic.posts} {tr("replies")}</span><span>{topic.views} {tr("views")}</span>
          <span>{formatDate(topic.created_at)}</span>
          {topic.closed ? <span className="ry-assembly-tag">{tr("Closed")}</span> : null}
          {topic.solved ? <span className="ry-assembly-tag">{tr("Solved")}</span> : null}
        </div>
        {topic.tags.length ? <div className="ry-assembly-tag-row">{topic.tags.map((tag: string) => <Link key={tag} href={`/assembly/search?tag=${encodeURIComponent(tag)}`}>#{tag}</Link>)}</div> : null}
        {user && settings.subscriptions ? <TopicSubscription topicId={topic.id} initialActive={await isSubscribed("topic", topic.id, user.id)} /> : null}
      </article>
      <TopicActions topic={topic} initialBody={plainPostText(firstPost?.body || "")} canEdit={canEdit} canModerate={canModerate} />
      {user ? <ReportButton itemType="topic" itemId={topic.id} /> : null}
      <DiscussionView
        posts={posts.items}
        question={topic.topic_type === "question"}
        threadedNesting={settings.threadedNesting}
        tr={tr}
        reactions={reactions}
        canReply={canReply}
        canReact={canReact}
        canAnswer={canAnswer}
        canModerate={canModerate}
        topicId={topic.id}
        forumId={forum.id}
        signedIn={!!user}
        viewerId={viewer.id}
        canAttach={canAttach}
        attachmentMax={settings.attachmentsPerPost}
        canPrivate={canPrivate}
      />
      {canReply ? <ReplyComposer topicId={topic.id} forumId={forum.id} attachmentMax={settings.attachmentsPerPost} canPrivate={canPrivate} {...(canAttach ? { canAttach: true } : {})} /> : <div className="ry-assembly-card">{topic.closed ? tr("This topic is closed.") : tr("Sign in to reply.")}</div>}
    </div>
  );
}

function plainPostText(value: string): string {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
