import { getTranslator } from "@/lib/i18n-server";
import { currentUser } from "@/lib/auth";
import { listActivity, unreadCount } from "@/lib/assembly/activity";
import ActivityFeed from "@/components/assembly/ActivityFeed";

export const dynamic = "force-dynamic";

export default async function ActivityPage() {
  const tr = getTranslator();
  const user = await currentUser();
  if (!user) return <div className="ry-assembly-card">{tr("Sign in to see your activity.")}</div>;
  const items = await listActivity({ userId: user.id, limit: 100 });
  const unread = await unreadCount(user.id);
  return (
    <div data-testid="assembly-activity">
      <div className="ry-assembly-intro"><h1>{tr("Activity")}</h1><p>{unread} {tr("unread")}</p></div>
      <ActivityFeed items={items} />
    </div>
  );
}
