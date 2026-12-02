"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";
import ReportButton from "./ReportButton";

export default function PostActions({
  postId, topicId, canReact, canAnswer, canModerate, signedIn, reactions,
}: {
  postId: number; topicId: number; canReact: boolean; canAnswer: boolean; canModerate: boolean;
  signedIn: boolean; reactions: Record<string, number>;
}) {
  const { t: tr } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [counts, setCounts] = useState(reactions);
  const [error, setError] = useState("");

  async function run(path: string, body: unknown) {
    setBusy(true); setError("");
    try {
      const result = await api<any>(path, { method: "POST", body: JSON.stringify(body) });
      if (result?.counts) setCounts(result.counts);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const reactionsList: Array<[string, string]> = [["like", tr("Like")], ["love", tr("Love")], ["useful", tr("Useful")]];
  return (
    <div className="ry-assembly-post-actions">
      {signedIn && canReact ? reactionsList.map(([key, label]) => (
        <button key={key} type="button" className="ry-assembly-reaction-btn" disabled={busy}
          onClick={() => run("/api/assembly/topics", { action: "react", postId, reaction: key })}>
          {label} {counts[key] || 0}
        </button>
      )) : Object.entries(counts).map(([key, count]) => (
        <span key={key} className="ry-assembly-reaction">{tr(key)} {count}</span>
      ))}
      {signedIn ? (
        <button type="button" className="ry-assembly-reaction-btn" disabled={busy}
          onClick={() => run("/api/assembly/topics", { action: "bookmark", postId })}>{tr("Save")}</button>
      ) : null}
      {canAnswer ? (
        <button type="button" className="ry-assembly-reaction-btn" disabled={busy}
          onClick={() => run("/api/assembly/topics", { action: "answer", id: postId, topicId })}>{tr("Accept answer")}</button>
      ) : null}
      {canModerate ? (
        <>
          <button type="button" className="ry-assembly-reaction-btn" disabled={busy}
            onClick={() => run("/api/assembly/topics", { action: "post-status", id: postId, status: "approved" })}>{tr("Approve")}</button>
          <button type="button" className="ry-assembly-reaction-btn" disabled={busy}
            onClick={() => run("/api/assembly/topics", { action: "post-status", id: postId, status: "spam" })}>{tr("Spam")}</button>
          <button type="button" className="ry-assembly-reaction-btn" disabled={busy}
            onClick={() => { if (confirm(tr("Delete this reply?"))) run("/api/assembly/topics", { action: "delete-post", id: postId }); }}>{tr("Delete")}</button>
        </>
      ) : null}
      {signedIn ? <ReportButton itemType="post" itemId={postId} /> : null}
      {error ? <span className="ry-assembly-error" role="alert">{error}</span> : null}
    </div>
  );
}
