import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslator } from "@/lib/i18n-server";
import { getForumBySlug, listForums } from "@/lib/assembly/forums";
import { listTopics } from "@/lib/assembly/topics";
import { getAssemblySettings } from "@/lib/assembly/settings";
import { currentUser } from "@/lib/auth";
import { viewerFromUser, forumCan } from "@/lib/assembly/permissions";
import TopicComposer from "@/components/assembly/TopicComposer";
import ForumTopicsView from "@/components/assembly/ForumTopicsView";
import type { Metadata } from "next";
import { assemblyForumMetadata } from "@/lib/assembly/seo";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  return assemblyForumMetadata(slug);
}

export default async function ForumPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ page?: string }> }) {
  const { slug } = await params;
  const query = await searchParams;
  const forum = await getForumBySlug(decodeURIComponent(slug));
  if (!forum) notFound();
  const tr = getTranslator();
  const user = await currentUser();
  const viewer = viewerFromUser(user);
  if (forum.status !== "active" && viewer.role !== "administrator") notFound();
  if (!(await forumCan(viewer, forum, "view"))) return <div className="ry-assembly-card">{tr("You do not have access to this forum.")}</div>;
  const settings = await getAssemblySettings();
  const forums = await listForums({ viewer });
  const children = forums.filter((item) => item.parent_id === forum.id);
  const page = Math.max(1, Math.trunc(Number(query.page) || 1));
  const topics = await listTopics({ forumId: forum.id, includePrivate: false, limit: settings.topicsPerPage, offset: (page - 1) * settings.topicsPerPage });
  const canPost = await forumCan(viewer, forum, "create_topic");
  const allowGuest = !user && settings.guestPosting && canPost;
  return (
    <div data-testid="assembly-forum">
      <nav className="ry-assembly-breadcrumb"><Link href="/assembly">{tr("Forums")}</Link> / {forum.title}</nav>
      <div className="ry-assembly-intro"><h1>{forum.title}</h1><p>{forum.description}</p></div>
      {children.length ? <div className="ry-assembly-subforums">
        {children.map((child) => <Link key={child.id} href={`/assembly/f/${child.slug}`}>{child.title} <small>{child.topics} {tr("topics")}</small></Link>)}
      </div> : null}
      {canPost || allowGuest ? <TopicComposer forumId={forum.id} canPost={canPost} allowGuest={allowGuest} canAttach={!!user && await forumCan(viewer, forum, "attach")} attachmentMax={settings.attachmentsPerPost} /> : null}
      <section className="ry-assembly-section">
        <h2>{tr("Discussions")}</h2>
        <ForumTopicsView topics={topics.items} layout={Number(forum.layout) || settings.defaultLayout} tr={tr} />
        {topics.total > settings.topicsPerPage ? <nav className="ry-assembly-pagination" aria-label={tr("Pagination")}>
          {page > 1 ? <Link href={`/assembly/f/${forum.slug}?page=${page - 1}`}>{tr("Previous")}</Link> : null}
          <span>{page} / {Math.max(1, Math.ceil(topics.total / settings.topicsPerPage))}</span>
          {page * settings.topicsPerPage < topics.total ? <Link href={`/assembly/f/${forum.slug}?page=${page + 1}`}>{tr("Next")}</Link> : null}
        </nav> : null}
      </section>
    </div>
  );
}
