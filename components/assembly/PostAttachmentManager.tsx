"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";
import AttachmentUploader, { type PendingAttachment } from "./AttachmentUploader";

export default function PostAttachmentManager({ postId, forumId, initial, maxFiles }: {
  postId: number;
  forumId: number;
  initial: PendingAttachment[];
  maxFiles: number;
}) {
  const { t: tr } = useI18n();
  const router = useRouter();
  const [attachments, setAttachments] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await api("/api/assembly/topics", {
        method: "POST",
        body: JSON.stringify({ action: "replace-attachments", id: postId, attachmentIds: attachments.map((file) => file.id) }),
      });
      setSaved(true);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return <details className="ry-assembly-inline-reply">
    <summary>{tr("Attachments")}</summary>
    <AttachmentUploader forumId={forumId} maxFiles={maxFiles} initial={initial} onChange={(next) => { setAttachments(next); setSaved(false); }} />
    <button type="button" className="rm-btn small" disabled={busy} onClick={() => void save()}>{busy ? tr("Saving…") : tr("Save attachments")}</button>
    {saved ? <span className="ry-assembly-success" role="status">{tr("Saved")}</span> : null}
    {error ? <p className="ry-assembly-error" role="alert">{error}</p> : null}
  </details>;
}
