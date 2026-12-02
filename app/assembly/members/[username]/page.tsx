import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslator } from "@/lib/i18n-server";
import { getDb } from "@/lib/db";
import { ensureProfile, getProfile, listGroups, publicProfile } from "@/lib/assembly/members";
import { getTopic, listTopics } from "@/lib/assembly/topics";
import { getPost } from "@/lib/assembly/posts";
import { getForum } from "@/lib/assembly/forums";
import { currentUser } from "@/lib/auth";
import { forumCan, groupCan, viewerFromUser, type AssemblyViewer } from "@/lib/assembly/permissions";
import { isFollowing, listBookmarks } from "@/lib/assembly/engagement";
import { accessibleForumIds } from "@/lib/assembly/access";
import { FollowMember, ProfileEditor } from "@/components/assembly/ProfileActions";
import { formatDate } from "@/lib/format";
import type { User } from "@/lib/types";

export const dynamic = "force-dynamic";

type MemberTab = "activity" | "bookmarks" | "subscriptions" | "followers" | "following";

export default async function MemberProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { username } = await params;
  const tr = getTranslator();
  const row = await getDb().one("SELECT id FROM users WHERE username=$1", decodeURIComponent(username));
  if (!row) notFound();
  const memberId = Number(row.id);
  await ensureProfile(memberId);
  const profile = await getProfile(memberId);
  if (!profile) notFound();
  const user = await currentUser();
  const viewer = viewerFromUser(user);
  const canManage = await groupCan(viewer, "manage_members");
  if (profile.status !== "active" && (!user || (user.id !== memberId && !canManage))) notFound();
  const safeProfile = publicProfile(profile);
  const isSelf = !!user && user.id === memberId;
  const groups = await listGroups();
  const group = groups.find((item) => item.id === profile.group_id);
  const topics = await listTopics({ userId: memberId, forumIds: await accessibleForumIds(viewer), limit: 10, includePrivate: false });
  const [subscriptionCount, followerCount, followingCount] = await Promise.all([
    getDb().one(
      "SELECT COUNT(*)::int AS count FROM ry_assembly_subscriptions WHERE user_id=$1 AND active=1 AND item_type IN ('topic','forum')",
      memberId,
    ),
    getDb().one(
      "SELECT COUNT(*)::int AS count FROM ry_assembly_follows WHERE item_type='user' AND item_id=$1 AND active=1",
      memberId,
    ),
    getDb().one(
      "SELECT COUNT(*)::int AS count FROM ry_assembly_follows WHERE item_type='user' AND user_id=$1 AND active=1",
      memberId,
    ),
  ]);
  const query = await searchParams;
  const requestedTab = String(query.tab || "activity");
  const effectiveTab: MemberTab = requestedTab === "bookmarks" && !isSelf
    ? "activity"
    : ["activity", "bookmarks", "subscriptions", "followers", "following"].includes(requestedTab)
      ? requestedTab as MemberTab
      : "activity";

  let subscriptions: any[] = [];
  let followers: any[] = [];
  let following: any[] = [];
  let bookmarks: any[] = [];
  if (effectiveTab === "subscriptions") subscriptions = await listVisibleSubscriptions(viewer, user, memberId, canManage);
  if (effectiveTab === "followers") followers = await listMemberConnections(memberId, "followers");
  if (effectiveTab === "following") following = await listMemberConnections(memberId, "following");
  if (effectiveTab === "bookmarks" && isSelf && user) bookmarks = await visibleBookmarks(viewer, user, memberId, canManage);

  const basePath = `/assembly/members/${encodeURIComponent(safeProfile.username)}`;
  const tabs: Array<{ key: MemberTab; label: string; count?: number }> = [
    { key: "activity", label: tr("Activity"), count: Number(safeProfile.topics || 0) },
    { key: "subscriptions", label: tr("Subscriptions"), count: Number(subscriptionCount?.count || 0) },
    { key: "followers", label: tr("Followers"), count: Number(followerCount?.count || 0) },
    { key: "following", label: tr("Following"), count: Number(followingCount?.count || 0) },
  ];
  if (isSelf) tabs.splice(1, 0, { key: "bookmarks", label: tr("Bookmarks") });

  return (
    <div data-testid="assembly-member">
      <div className="ry-assembly-intro">
        <h1>{safeProfile.display_name || safeProfile.username}</h1>
        <p>{safeProfile.title || group?.user_title || tr("Member")} · {tr("Joined")} {formatDate(safeProfile.created_at)}</p>
        {user && user.id !== memberId ? <FollowMember userId={memberId} initialActive={await isFollowing(user.id, memberId)} /> : null}
      </div>
      <nav className="ry-assembly-subforums" aria-label={tr("Member sections")}>
        {tabs.map((tab) => (
          <Link key={tab.key} href={`${basePath}?tab=${tab.key}`} aria-current={effectiveTab === tab.key ? "page" : undefined}>
            {tab.label}{tab.count === undefined ? null : ` (${tab.count})`}
          </Link>
        ))}
      </nav>
      <div className="ry-assembly-grid">
        <section className="ry-assembly-card">
          <h2>{tr("Statistics")}</h2>
          <ul className="ry-assembly-member-list">
            <li><span>{tr("topics")}</span><span>{safeProfile.topics}</span></li>
            <li><span>{tr("replies")}</span><span>{safeProfile.posts}</span></li>
            <li><span>{tr("Best answer")}</span><span>{safeProfile.answers}</span></li>
            <li><span>{tr("points")}</span><span>{safeProfile.points}</span></li>
          </ul>
        </section>
        <section className="ry-assembly-card">
          <h2>{tr("About")}</h2>
          <p>{safeProfile.about || tr("No details provided.")}</p>
          {safeProfile.location ? <p>{tr("Location")}: {safeProfile.location}</p> : null}
          {safeProfile.occupation ? <p>{tr("Occupation")}: {safeProfile.occupation}</p> : null}
          {safeProfile.signature ? <p className="ry-assembly-signature">{safeProfile.signature}</p> : null}
        </section>
      </div>
      {isSelf ? <section className="ry-assembly-section"><ProfileEditor profile={safeProfile} /></section> : null}

      {effectiveTab === "activity" ? (
        <section className="ry-assembly-section" data-testid="assembly-member-activity">
          <h2>{tr("Recent discussions")}</h2>
          <ul className="ry-assembly-thread-list">
            {topics.items.map((topic) => <li key={topic.id}>
              <Link href={`/assembly/t/${topic.slug}`}>{topic.title}</Link>
              <span>{formatDate(topic.created_at)}</span>
            </li>)}
            {!topics.items.length && <li>{tr("No discussions yet.")}</li>}
          </ul>
        </section>
      ) : null}

      {effectiveTab === "subscriptions" ? (
        <section className="ry-assembly-section" data-testid="assembly-member-subscriptions">
          <h2>{tr("Subscriptions")}</h2>
          {isSelf ? <p><Link href="/assembly/account?tab=subscriptions">{tr("Manage your subscriptions")}</Link></p> : null}
          <ul className="ry-assembly-thread-list">
            {subscriptions.map((item) => <li key={`${item.itemType}-${item.itemId}`}>
              <Link href={item.itemType === "topic" ? `/assembly/t/${item.slug}` : `/assembly/f/${item.slug}`}>{item.title}</Link>
              <span>{item.itemType === "topic" ? tr("Topic") : tr("Forum")}</span>
            </li>)}
            {!subscriptions.length && <li>{tr("No public subscriptions to show.")}</li>}
          </ul>
        </section>
      ) : null}

      {effectiveTab === "followers" ? (
        <section className="ry-assembly-section" data-testid="assembly-member-followers">
          <h2>{tr("Followers")}</h2>
          {memberList(followers, tr("No followers yet."))}
        </section>
      ) : null}

      {effectiveTab === "following" ? (
        <section className="ry-assembly-section" data-testid="assembly-member-following">
          <h2>{tr("Following")}</h2>
          {memberList(following, tr("No following yet."))}
        </section>
      ) : null}

      {effectiveTab === "bookmarks" && isSelf ? (
        <section className="ry-assembly-section" data-testid="assembly-member-bookmarks">
          <h2>{tr("Bookmarks")}</h2>
          <p><Link href="/assembly/account?tab=bookmarks">{tr("Manage your bookmarks")}</Link></p>
          <ul className="ry-assembly-thread-list">
            {bookmarks.map((item) => <li key={item.id}>
              <Link href={`/assembly/t/${item.topic_slug}`}>{item.topic_title}</Link>
              <span>{formatDate(item.created_at)}</span>
            </li>)}
            {!bookmarks.length && <li>{tr("No bookmarks yet.")}</li>}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function memberList(people: any[], empty: string) {
  if (!people.length) return <p>{empty}</p>;
  return (
    <ul className="ry-assembly-thread-list">
      {people.map((person) => (
        <li key={person.user_id}>
          <Link href={`/assembly/members/${encodeURIComponent(person.username)}`}>{person.display_name || person.username}</Link>
          <span>@{person.username}</span>
        </li>
      ))}
    </ul>
  );
}

async function listMemberConnections(memberId: number, direction: "followers" | "following"): Promise<any[]> {
  const ownerColumn = direction === "followers" ? "item_id" : "user_id";
  const rows = await getDb().many(
    `SELECT COALESCE(p.user_id,f.item_id) AS user_id,u.username,u.display_name,u.role,
       COALESCE(p.title,'') AS title,COALESCE(p.topics,0) AS topics,COALESCE(p.posts,0) AS posts,
       COALESCE(p.points,0) AS points,COALESCE(p.status,'active') AS status,COALESCE(p.created_at,u.created_at) AS created_at
     FROM ry_assembly_follows f
     JOIN users u ON u.id=f.item_id
     LEFT JOIN ry_assembly_profiles p ON p.user_id=f.item_id
     WHERE f.item_type='user' AND f.active=1 AND f.${ownerColumn}=$1 AND COALESCE(p.status,'active')='active'
     ORDER BY u.display_name,u.username LIMIT 100`,
    memberId,
  );
  return rows.map(publicProfile);
}

async function listVisibleSubscriptions(
  viewer: AssemblyViewer,
  user: User | null,
  memberId: number,
  canModerate: boolean,
): Promise<any[]> {
  const rows = await getDb().many(
    `SELECT s.item_type,s.item_id,
       t.title AS topic_title,t.slug AS topic_slug,t.status AS topic_status,t.private AS topic_private,
       t.user_id AS topic_user_id,t.forum_id AS topic_forum_id,
       f.title AS forum_title,f.slug AS forum_slug,f.status AS forum_status
     FROM ry_assembly_subscriptions s
     LEFT JOIN ry_assembly_topics t ON s.item_type='topic' AND t.id=s.item_id
     LEFT JOIN ry_assembly_forums f ON s.item_type='forum' AND f.id=s.item_id
     WHERE s.user_id=$1 AND s.active=1 AND s.item_type IN ('topic','forum')
     ORDER BY s.created_at DESC,s.id DESC LIMIT 100`,
    memberId,
  );
  const visible: any[] = [];
  for (const row of rows) {
    if (row.item_type === "topic") {
      if (!row.topic_title) continue;
      const forum = await getForum(Number(row.topic_forum_id));
      if (!await canViewMemberTopic(viewer, user, {
        status: row.topic_status,
        private: row.topic_private,
        user_id: row.topic_user_id,
        forum_id: row.topic_forum_id,
      }, forum, canModerate)) continue;
      visible.push({ itemType: "topic", itemId: Number(row.item_id), title: row.topic_title, slug: row.topic_slug });
    } else {
      if (!row.forum_title) continue;
      const forum = await getForum(Number(row.item_id));
      if (!forum || !(await forumCan(viewer, forum, "view")) || (forum.status !== "active" && !canModerate)) continue;
      visible.push({ itemType: "forum", itemId: Number(row.item_id), title: row.forum_title, slug: row.forum_slug });
    }
  }
  return visible;
}

async function visibleBookmarks(
  viewer: AssemblyViewer,
  user: User,
  memberId: number,
  canModerate: boolean,
): Promise<any[]> {
  const rows = await listBookmarks(memberId);
  const visible: any[] = [];
  for (const bookmark of rows) {
    const topic = await getTopic(Number(bookmark.topic_id));
    if (!topic) continue;
    const forum = await getForum(Number(topic.forum_id));
    if (!await canViewMemberTopic(viewer, user, topic, forum, canModerate)) continue;
    const post = await getPost(Number(bookmark.id));
    if (!post) continue;
    if (post.status !== "approved" && post.user_id !== user.id && !canModerate) continue;
    if (post.private && topic.user_id !== user.id && !canModerate) continue;
    visible.push(bookmark);
  }
  return visible;
}

async function canViewMemberTopic(
  viewer: AssemblyViewer,
  user: User | null,
  topic: any,
  forum: any | null,
  canModerate: boolean,
): Promise<boolean> {
  if (!forum || !(await forumCan(viewer, forum, "view"))) return false;
  if (forum.status !== "active" && !canModerate) return false;
  if (topic.status !== "approved" && (!user || topic.user_id !== user.id) && !canModerate) return false;
  if (topic.private && (!user || topic.user_id !== user.id) && !canModerate) return false;
  return true;
}
