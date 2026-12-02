"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";

type ReportItemType = "topic" | "post";
const REPORT_REASONS = ["spam", "harassment", "inappropriate", "off_topic", "misinformation", "copyright", "other"] as const;

const REASON_LABELS: Record<string, string> = {
  spam: "Spam",
  harassment: "Harassment",
  inappropriate: "Inappropriate content",
  off_topic: "Off topic",
  misinformation: "Misinformation",
  copyright: "Copyright concern",
  other: "Other",
};

export function ReportButton({
  itemType,
  itemId,
  className = "ry-assembly-reaction-btn",
}: {
  itemType: ReportItemType;
  itemId: number;
  className?: string;
}) {
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("spam");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await api<{ duplicate?: boolean }>("/api/assembly/reports", {
        method: "POST",
        body: JSON.stringify({ action: "report", itemType, itemId, reason, details }),
      });
      setMessage(result.duplicate ? tr("You already have an open report for this item.") : tr("Report submitted. Thank you."));
      setDetails("");
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ry-assembly-report">
      <button type="button" className={className} aria-expanded={open} onClick={() => { setOpen((value) => !value); setError(""); }}>
        {tr("Report")}
      </button>
      {message ? <span className="ry-assembly-success" role="status">{message}</span> : null}
      {open ? (
        <form className="ry-assembly-card mt-4" onSubmit={submit}>
          <strong>{tr("Report content")}</strong>
          <label>
            {tr("Reason")}
            <select value={reason} onChange={(event) => setReason(event.target.value)} required>
              {REPORT_REASONS.map((value) => <option key={value} value={value}>{tr(REASON_LABELS[value])}</option>)}
            </select>
          </label>
          <label>
            {tr("Details")}
            <textarea rows={3} maxLength={2000} value={details} onChange={(event) => setDetails(event.target.value)} placeholder={tr("Add any helpful details (optional).")} />
          </label>
          {error ? <span className="ry-assembly-error" role="alert">{error}</span> : null}
          <div className="ry-assembly-post-actions">
            <button type="submit" className="rm-btn primary small" disabled={busy}>{busy ? tr("Submitting…") : tr("Submit report")}</button>
            <button type="button" className="ry-assembly-reaction-btn" disabled={busy} onClick={() => setOpen(false)}>{tr("Cancel")}</button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export default ReportButton;
