"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";
import AttachmentUploader, { type PendingAttachment } from "./AttachmentUploader";

export default function ReplyComposer({ topicId, parentId = 0, onDone, forumId, canAttach = false, attachmentMax = 5, canPrivate = false }: { topicId: number; parentId?: number; onDone?: () => void; forumId?: number; canAttach?: boolean; attachmentMax?: number; canPrivate?: boolean }) {
  const { t: tr } = useI18n();
  const router = useRouter();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [isPrivate, setPrivate] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await api("/api/assembly/topics", { method: "POST", body: JSON.stringify({ action: "reply", topicId, body, parentId, private: isPrivate, attachmentIds: attachments.map((file) => file.id) }) });
      setBody(""); setAttachments([]); setPrivate(false); onDone?.(); router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return (
    <form className="ry-assembly-reply" onSubmit={submit} data-testid="reply-composer">
      <label>{tr("Your reply")}<textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} required /></label>
      {canPrivate ? <label className="ry-assembly-private-option"><input type="checkbox" checked={isPrivate} onChange={(event) => setPrivate(event.target.checked)} />{tr("Private reply")}</label> : null}
      {canAttach && forumId ? <AttachmentUploader forumId={forumId} topicId={topicId} maxFiles={attachmentMax} onChange={setAttachments} /> : null}
      {error && <p className="ry-assembly-error" role="alert">{error}</p>}
      <button className="rm-btn primary" disabled={busy}>{busy ? tr("Posting…") : tr("Post reply")}</button>
    </form>
  );
}
