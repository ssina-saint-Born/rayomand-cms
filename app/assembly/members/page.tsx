import Link from "next/link";
import { getTranslator } from "@/lib/i18n-server";
import { listProfiles, listGroups } from "@/lib/assembly/members";

export const dynamic = "force-dynamic";

export default async function MembersPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const tr = getTranslator();
  const query = await searchParams;
  const page = Math.max(1, Math.trunc(Number(query.page) || 1));
  const profiles = await listProfiles({ limit: 50, offset: (page - 1) * 50 });
  const groups = await listGroups();
  return (
    <div data-testid="assembly-members">
      <div className="ry-assembly-intro"><h1>{tr("Members")}</h1><p>{profiles.total} {tr("members")}</p></div>
      <div className="ry-assembly-subforums">
        {groups.map((group) => <span key={group.id} style={{ color: group.color || undefined }}>{group.name}</span>)}
      </div>
      <div className="ry-assembly-member-cards">
        {profiles.items.map((profile) => <Link key={profile.user_id} className="ry-assembly-member-card" href={`/assembly/members/${profile.username}`}>
          <strong>{profile.display_name || profile.username}</strong>
          <small>{profile.title}</small>
          <span>{profile.topics} {tr("topics")} · {profile.posts} {tr("replies")} · {profile.points} {tr("points")}</span>
        </Link>)}
        {!profiles.items.length && <p>{tr("No members yet.")}</p>}
      </div>
      {profiles.total > 50 ? <nav className="ry-assembly-pagination" aria-label={tr("Pagination")}>
        {page > 1 ? <Link href={`/assembly/members?page=${page - 1}`}>{tr("Previous")}</Link> : null}
        <span>{page} / {Math.max(1, Math.ceil(profiles.total / 50))}</span>
        {page * 50 < profiles.total ? <Link href={`/assembly/members?page=${page + 1}`}>{tr("Next")}</Link> : null}
      </nav> : null}
    </div>
  );
}
