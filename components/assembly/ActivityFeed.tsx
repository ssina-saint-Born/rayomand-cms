"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";

const EVENT_LABELS: Record<string, string> = {
  new_topic: "New discussion",
  new_reply: "New reply",
  mention: "You were mentioned",
  best_answer: "Best answer",
  new_reaction: "New reaction",
  followed_topic: "New discussion from a followed member",
  followed_reply: "New reply from a followed member",
};

export default function ActivityFeed({ items }: { items: any[] }) {
  const { t: tr } = useAssemblyI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api("/api/assembly/members", { method: "POST", body: JSON.stringify(body) });
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <div data-testid="assembly-activity-feed">
    <div className="ry-assembly-activity-tools">
      <button type="button" className="rm-btn small" disabled={busy || !items.length} onClick={() => run({ action: "activity-read" })}>{tr("Mark all read")}</button>
      {error ? <span className="ry-assembly-error" role="alert">{error}</span> : null}
    </div>
    <ul className="ry-assembly-thread-list">
      {items.map((item) => <li key={item.id} className={item.is_new ? "is-new" : ""}>
        <div>
          <strong>{tr(EVENT_LABELS[item.type] || item.type)}</strong>
          {item.permalink ? <Link href={item.permalink}>{item.content || tr("View")}</Link> : <span>{item.content}</span>}
          <span>{new Date(item.date * 1000).toLocaleString()}</span>
        </div>
        <div className="ry-assembly-activity-actions">
          {item.is_new ? <button type="button" disabled={busy} onClick={() => run({ action: "activity-read", ids: [item.id] })}>{tr("Mark read")}</button> : null}
          <button type="button" disabled={busy} onClick={() => run({ action: "activity-delete", id: item.id })}>{tr("Delete")}</button>
        </div>
      </li>)}
      {!items.length ? <li>{tr("No activity yet.")}</li> : null}
    </ul>
  </div>;
}
