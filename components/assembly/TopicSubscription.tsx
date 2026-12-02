"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";

export default function TopicSubscription({ topicId, initialActive }: { topicId: number; initialActive: boolean }) {
  const { t: tr } = useAssemblyI18n();
  const [active, setActive] = useState(initialActive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function toggle() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ active: boolean }>("/api/assembly/topics", {
        method: "POST",
        body: JSON.stringify({ action: "subscribe", itemType: "topic", itemId: topicId }),
      });
      setActive(result.active);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <span className="ry-assembly-subscription">
    <button type="button" className="ry-assembly-reaction-btn" disabled={busy} onClick={toggle}>
      {active ? tr("Unsubscribe") : tr("Subscribe")}
    </button>
    {error ? <span className="ry-assembly-error" role="alert">{error}</span> : null}
  </span>;
}
