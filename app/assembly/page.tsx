import Link from "next/link";
import { getTranslator } from "@/lib/i18n-server";
import { listForums } from "@/lib/assembly/forums";
import { listTopics } from "@/lib/assembly/topics";
import { listProfiles } from "@/lib/assembly/members";
import { getAssemblySettings } from "@/lib/assembly/settings";
import { formatDate } from "@/lib/format";
import { currentUser } from "@/lib/auth";
import { viewerFromUser } from "@/lib/assembly/permissions";
import { accessibleForumIds } from "@/lib/assembly/access";

export const dynamic = "force-dynamic";

export default async function AssemblyHome() {
  const tr = getTranslator();
  const settings = await getAssemblySettings();
  if (!settings.enabled) return <div className="ry-assembly-card">{tr("The assembly is currently unavailable.")}</div>;
  await ensureAssemblyDefaults();
  const viewer = viewerFromUser(await currentUser());
  const forums = await listForums({ viewer });
  const recent = (await listTopics({ forumIds: await accessibleForumIds(viewer), limit: 10 })).items;
  const members = (await listProfiles({ limit: 5 })).items;
  const categories = forums.filter((forum) => forum.parent_id === 0);
  return (
    <div data-testid="assembly-home">
      <div className="ry-assembly-intro">
        <h1>{tr("Community discussions")}</h1>
        <p>{tr("Browse forums, start discussions, and connect with other members.")}</p>
      </div>
      <section className="ry-assembly-section">
        <h2>{tr("Forums")}</h2>
        <div className="ry-assembly-list">
          {categories.map((forum) => <ForumBlock key={forum.id} forum={forum} forums={forums} tr={tr} />)}
          {!categories.length && <p>{tr("No forums yet.")}</p>}
        </div>
      </section>
      <div className="ry-assembly-grid">
        <section className="ry-assembly-section">
          <h2>{tr("Recent discussions")}</h2>
          <ul className="ry-assembly-thread-list">
            {recent.map((topic) => <li key={topic.id}>
              <Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link>
              <span>{topic.forum_title} · {formatDate(topic.last_post_at)}</span>
            </li>)}
            {!recent.length && <li>{tr("No discussions yet.")}</li>}
          </ul>
          <Link href="/assembly/recent">{tr("View all")} →</Link>
        </section>
        <section className="ry-assembly-section">
          <h2>{tr("Top members")}</h2>
          <ul className="ry-assembly-member-list">
            {members.map((member) => <li key={member.user_id}>
              <Link href={`/assembly/members/${member.username}`}>{member.display_name || member.username}</Link>
              <span>{member.points} {tr("points")}</span>
            </li>)}
          </ul>
          <Link href="/assembly/members">{tr("View all")} →</Link>
        </section>
      </div>
    </div>
  );
}

function ForumBlock({ forum, forums, tr }: { forum: any; forums: any[]; tr: (s: string) => string }) {
  const children = forums.filter((item) => item.parent_id === forum.id);
  return (
    <div className="ry-assembly-forum-block">
      <div className="ry-assembly-forum-head">
        <Link href={`/assembly/f/${forum.slug}`}>{forum.title}</Link>
        <span>{forum.topics} {tr("topics")} · {forum.posts} {tr("replies")}</span>
      </div>
      {forum.description ? <p>{forum.description}</p> : null}
      {children.length ? <div className="ry-assembly-subforums">
        {children.map((child) => <Link key={child.id} href={`/assembly/f/${child.slug}`}>{child.title} <small>{child.topics}</small></Link>)}
      </div> : null}
    </div>
  );
}

async function ensureAssemblyDefaults() {
  const { ensureAssemblyDefaults } = await import("@/lib/assembly/settings");
  await ensureAssemblyDefaults();
}
