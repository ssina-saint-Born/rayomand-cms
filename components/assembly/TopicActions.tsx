"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";

export default function TopicActions({ topic, initialBody, canEdit, canModerate }: { topic: any; initialBody: string; canEdit: boolean; canModerate: boolean }) {
  const { t: tr } = useAssemblyI18n();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState({
    title: topic.title,
    body: initialBody,
    tags: Array.isArray(topic.tags) ? topic.tags.join(", ") : "",
    topicType: topic.topic_type,
    private: !!topic.private,
  });

  async function run(body: unknown, refresh = true) {
    setBusy(true);
    setError("");
    try {
      await api("/api/assembly/topics", { method: "POST", body: JSON.stringify(body) });
      setEditing(false);
      if (refresh) router.refresh();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!canEdit && !canModerate) return null;
  return <section className="ry-assembly-section" data-testid="assembly-topic-actions">
    <div className="ry-assembly-post-actions">
      {canEdit ? <button type="button" className="rm-btn small" disabled={busy} onClick={() => setEditing(!editing)}>{editing ? tr("Cancel") : tr("Edit")}</button> : null}
      {canEdit ? <button type="button" className="rm-btn small" disabled={busy} onClick={() => {
        if (confirm(tr("Delete this discussion?"))) run({ action: "delete-topic", id: topic.id }, false).then((deleted) => { if (deleted) router.push("/assembly"); });
      }}>{tr("Delete")}</button> : null}
      {canModerate ? <>
        <button type="button" className="rm-btn small" disabled={busy} onClick={() => run({ action: "topic-flag", id: topic.id, flag: "closed", value: topic.closed ? 0 : 1 })}>{topic.closed ? tr("Reopen") : tr("Close")}</button>
        <button type="button" className="rm-btn small" disabled={busy} onClick={() => run({ action: "topic-flag", id: topic.id, flag: "private", value: topic.private ? 0 : 1 })}>{topic.private ? tr("Make public") : tr("Make private")}</button>
        {topic.status !== "approved" ? <button type="button" className="rm-btn small" disabled={busy} onClick={() => run({ action: "topic-flag", id: topic.id, flag: "status", value: "approved" })}>{tr("Approve")}</button> : null}
        <button type="button" className="rm-btn small" disabled={busy} onClick={() => run({ action: "topic-flag", id: topic.id, flag: "status", value: "spam" })}>{tr("Spam")}</button>
      </> : null}
    </div>
    {editing ? <form className="ry-assembly-card mt-4" onSubmit={(event) => {
      event.preventDefault();
      run({
        action: "edit-topic", id: topic.id, ...draft,
        tags: draft.tags.split(",").map((tag: string) => tag.trim()).filter(Boolean),
      });
    }}>
      <label>{tr("Title")}<input className="ry-input" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} required maxLength={250} /></label>
      <label>{tr("Type")}<select className="ry-input" value={draft.topicType} onChange={(event) => setDraft({ ...draft, topicType: event.target.value })}>
        <option value="normal">{tr("Discussion")}</option><option value="question">{tr("Question")}</option>
      </select></label>
      <label>{tr("Tags")}<input className="ry-input" value={draft.tags} onChange={(event) => setDraft({ ...draft, tags: event.target.value })} /></label>
      <label>{tr("Message")}<textarea className="ry-input" rows={8} value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} required /></label>
      <button className="rm-btn primary" disabled={busy}>{busy ? tr("Saving…") : tr("Save changes")}</button>
    </form> : null}
    {error ? <p className="ry-assembly-error" role="alert">{error}</p> : null}
  </section>;
}
