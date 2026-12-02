"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";

export interface PendingAttachment {
  id: number;
  filename: string;
  size: number;
}

export default function AttachmentUploader({ forumId, topicId, maxFiles, initial = [], onChange }: {
  forumId: number;
  topicId?: number;
  maxFiles: number;
  initial?: PendingAttachment[];
  onChange: (attachments: PendingAttachment[]) => void;
}) {
  const { t: tr } = useI18n();
  const [attachments, setAttachments] = useState<PendingAttachment[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function update(next: PendingAttachment[]) {
    setAttachments(next);
    onChange(next);
  }

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    if (attachments.length + files.length > maxFiles) {
      setError(tr("Too many files."));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const uploaded: PendingAttachment[] = [];
      for (const file of files) {
        const form = new FormData();
        form.set("file", file);
        form.set("forumId", String(forumId));
        if (topicId) form.set("topicId", String(topicId));
        const result = await api<any>("/api/assembly/attachments", { method: "POST", body: form });
        uploaded.push({ id: Number(result.id), filename: String(result.filename), size: Number(result.size) || 0 });
      }
      update([...attachments, ...uploaded]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(file: PendingAttachment) {
    try { await api(`/api/assembly/attachments?id=${file.id}`, { method: "DELETE" }); }
    catch { /* Attached files are detached when the post is saved. */ }
    finally { update(attachments.filter((item) => item.id !== file.id)); }
  }

  return <div className="ry-assembly-uploader">
    <span>{tr("Attachments")}</span>
    <input type="file" multiple disabled={busy || attachments.length >= maxFiles} onChange={upload} aria-label={tr("Upload file")} />
    {busy ? <small>{tr("Uploading…")}</small> : null}
    {error ? <p className="ry-assembly-error" role="alert">{error}</p> : null}
    {attachments.length ? <ul>
      {attachments.map((file) => <li key={file.id}>
        <span>{file.filename} <small>{Math.max(1, Math.ceil(file.size / 1024))} KB</small></span>
        <button type="button" onClick={() => void remove(file)}>{tr("Remove")}</button>
      </li>)}
    </ul> : null}
  </div>;
}
