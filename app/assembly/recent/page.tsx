import Link from "next/link";
import { getTranslator } from "@/lib/i18n-server";
import { listTopics } from "@/lib/assembly/topics";
import { getAssemblySettings } from "@/lib/assembly/settings";
import { formatDate } from "@/lib/format";
import { currentUser } from "@/lib/auth";
import { viewerFromUser } from "@/lib/assembly/permissions";
import { accessibleForumIds } from "@/lib/assembly/access";

export const dynamic = "force-dynamic";

export default async function RecentPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const tr = getTranslator();
  const query = await searchParams;
  const settings = await getAssemblySettings();
  const page = Math.max(1, Math.trunc(Number(query.page) || 1));
  const viewer = viewerFromUser(await currentUser());
  const topics = await listTopics({ forumIds: await accessibleForumIds(viewer), limit: settings.topicsPerPage, offset: (page - 1) * settings.topicsPerPage, order: "created" });
  return (
    <div data-testid="assembly-recent">
      <div className="ry-assembly-intro"><h1>{tr("Recent discussions")}</h1></div>
      <div className="ry-assembly-list">
        {topics.items.map((topic) => <div className="ry-assembly-topic-row" key={topic.id}>
          <div>
            <Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link>
            <span>{topic.forum_title}</span>
          </div>
          <span>{formatDate(topic.created_at)} · {topic.posts} {tr("replies")}</span>
        </div>)}
        {!topics.items.length && <p>{tr("No discussions yet.")}</p>}
      </div>
      {topics.total > settings.topicsPerPage ? <nav className="ry-assembly-pagination" aria-label={tr("Pagination")}>
        {page > 1 ? <Link href={`/assembly/recent?page=${page - 1}`}>{tr("Previous")}</Link> : null}
        <span>{page} / {Math.max(1, Math.ceil(topics.total / settings.topicsPerPage))}</span>
        {page * settings.topicsPerPage < topics.total ? <Link href={`/assembly/recent?page=${page + 1}`}>{tr("Next")}</Link> : null}
      </nav> : null}
    </div>
  );
}
