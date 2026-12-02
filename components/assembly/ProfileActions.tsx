"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";

export function FollowMember({ userId, initialActive }: { userId: number; initialActive: boolean }) {
  const { t: tr } = useAssemblyI18n();
  const router = useRouter();
  const [active, setActive] = useState(initialActive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function toggle() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ active: boolean }>("/api/assembly/members", {
        method: "POST",
        body: JSON.stringify({ action: "follow", userId }),
      });
      setActive(result.active);
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <span className="ry-assembly-subscription">
    <button type="button" className="rm-btn small" disabled={busy} onClick={toggle}>
      {active ? tr("Unfollow") : tr("Follow")}
    </button>
    {error ? <span className="ry-assembly-error" role="alert">{error}</span> : null}
  </span>;
}

export function ProfileEditor({ profile }: { profile: any }) {
  const { t: tr } = useAssemblyI18n();
  const router = useRouter();
  const [draft, setDraft] = useState({
    title: profile.title || "", location: profile.location || "", occupation: profile.occupation || "",
    about: profile.about || "", signature: profile.signature || "", timezone: profile.timezone || "",
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await api("/api/assembly/members", {
        method: "POST",
        body: JSON.stringify({ action: "update-profile", userId: profile.user_id, profile: draft }),
      });
      setMessage(tr("Profile saved"));
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <form className="ry-assembly-card" onSubmit={save} data-testid="assembly-profile-editor">
    <h2>{tr("Edit profile")}</h2>
    <div className="grid gap-3 md:grid-cols-2">
      <label>{tr("Title")}<input className="ry-input" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
      <label>{tr("Location")}<input className="ry-input" value={draft.location} onChange={(event) => setDraft({ ...draft, location: event.target.value })} /></label>
      <label>{tr("Occupation")}<input className="ry-input" value={draft.occupation} onChange={(event) => setDraft({ ...draft, occupation: event.target.value })} /></label>
      <label>{tr("Timezone")}<input className="ry-input" value={draft.timezone} onChange={(event) => setDraft({ ...draft, timezone: event.target.value })} /></label>
    </div>
    <label>{tr("About")}<textarea className="ry-input" rows={4} value={draft.about} onChange={(event) => setDraft({ ...draft, about: event.target.value })} /></label>
    <label>{tr("Signature")}<textarea className="ry-input" rows={3} value={draft.signature} onChange={(event) => setDraft({ ...draft, signature: event.target.value })} /></label>
    {message ? <p className="ry-assembly-success">{message}</p> : null}
    {error ? <p className="ry-assembly-error" role="alert">{error}</p> : null}
    <button className="rm-btn primary" disabled={busy}>{busy ? tr("Saving…") : tr("Save profile")}</button>
  </form>;
}
