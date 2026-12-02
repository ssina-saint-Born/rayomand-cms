import Link from "next/link";
import type { Metadata } from "next";
import { getTranslator } from "@/lib/i18n-server";
import { getDb } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { SubscriptionTokenActions } from "@/components/assembly/MemberCenter";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Email subscription",
  robots: { index: false, follow: false },
};

export default async function AssemblySubscriptionKeyPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const tr = getTranslator();
  if (!/^[a-f0-9]{32}$/i.test(key)) {
    return <div className="ry-assembly-card"><h1>{tr("Email subscription")}</h1><p>{tr("This subscription link is invalid.")}</p></div>;
  }
  const row = await getDb().one(
    `SELECT s.id,s.item_type,s.item_id,s.active,s.user_id,
       t.title AS topic_title,t.slug AS topic_slug,
       f.title AS forum_title,f.slug AS forum_slug
     FROM ry_assembly_subscriptions s
     LEFT JOIN ry_assembly_topics t ON s.item_type='topic' AND t.id=s.item_id
     LEFT JOIN ry_assembly_forums f ON s.item_type='forum' AND f.id=s.item_id
     WHERE s.confirm_key=$1 ORDER BY s.id DESC LIMIT 1`,
    key.toLowerCase(),
  );
  if (!row) {
    return <div className="ry-assembly-card"><h1>{tr("Email subscription")}</h1><p>{tr("This subscription link is invalid or has expired.")}</p></div>;
  }
  const user = await currentUser();
  const topic = row.item_type === "topic";
  const title = topic ? row.topic_title : row.forum_title;
  const slug = topic ? row.topic_slug : row.forum_slug;
  const active = !!row.active;
  return (
    <div className="ry-assembly-card" data-testid="assembly-subscription-key">
      <h1>{tr("Email subscription")}</h1>
      <h2>{title || tr("Unavailable item")}</h2>
      <p>{active ? tr("This subscription is active.") : tr("This subscription is not active yet.")}</p>
      {title && slug ? <p><Link href={topic ? `/assembly/t/${slug}` : `/assembly/f/${slug}`}>{tr("View item")}</Link></p> : null}
      <SubscriptionTokenActions
        confirmKey={key.toLowerCase()}
        initialActive={active}
        canConfirm={Number(row.user_id) === 0 && !active}
      />
      {user ? <p><Link href="/assembly/account?tab=subscriptions">{tr("Manage your subscriptions")}</Link></p> : null}
    </div>
  );
}
