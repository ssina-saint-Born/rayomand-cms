import { redirect } from "next/navigation";
import { getTranslator } from "@/lib/i18n-server";
import { currentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensureProfile, publicProfile } from "@/lib/assembly/members";
import { MemberCenter, type CenterPerson, type MemberCenterTab } from "@/components/assembly/MemberCenter";

export const dynamic = "force-dynamic";

export default async function AssemblyAccountPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const user = await currentUser();
  if (!user) redirect("/login?next=%2Fassembly%2Faccount");
  await ensureProfile(user.id);
  const query = await searchParams;
  const initialTab: MemberCenterTab = ["activity", "bookmarks", "subscriptions", "followers", "following"].includes(query.tab || "")
    ? query.tab as MemberCenterTab
    : "activity";
  const [followerRows, followingRows] = await Promise.all([
    getDb().many(
      `SELECT COALESCE(p.user_id,f.item_id) AS user_id,u.username,u.display_name,u.role,
         COALESCE(p.title,'') AS title,COALESCE(p.topics,0) AS topics,COALESCE(p.posts,0) AS posts,
         COALESCE(p.points,0) AS points,COALESCE(p.status,'active') AS status,COALESCE(p.created_at,u.created_at) AS created_at
       FROM ry_assembly_follows f
       JOIN users u ON u.id=f.item_id
       LEFT JOIN ry_assembly_profiles p ON p.user_id=f.item_id
       WHERE f.item_type='user' AND f.active=1 AND f.item_id=$1 AND COALESCE(p.status,'active')='active'
       ORDER BY u.display_name,u.username LIMIT 200`,
      user.id,
    ),
    getDb().many(
      `SELECT COALESCE(p.user_id,f.item_id) AS user_id,u.username,u.display_name,u.role,
         COALESCE(p.title,'') AS title,COALESCE(p.topics,0) AS topics,COALESCE(p.posts,0) AS posts,
         COALESCE(p.points,0) AS points,COALESCE(p.status,'active') AS status,COALESCE(p.created_at,u.created_at) AS created_at
       FROM ry_assembly_follows f
       JOIN users u ON u.id=f.item_id
       LEFT JOIN ry_assembly_profiles p ON p.user_id=f.item_id
       WHERE f.item_type='user' AND f.active=1 AND f.user_id=$1 AND COALESCE(p.status,'active')='active'
       ORDER BY u.display_name,u.username LIMIT 200`,
      user.id,
    ),
  ]);
  const followers = followerRows.map(publicProfile) as CenterPerson[];
  const following = followingRows.map(publicProfile) as CenterPerson[];
  const tr = getTranslator();
  return (
    <div data-testid="assembly-account">
      <MemberCenter
        viewer={{ userId: user.id, username: user.username, displayName: user.display_name }}
        initialTab={initialTab}
        followers={followers}
        following={following}
      />
      <p className="ry-assembly-meta">{tr("Only you can see this account center.")}</p>
    </div>
  );
}
