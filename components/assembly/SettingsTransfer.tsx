"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { Card, Notice } from "@/components/admin/ui";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";

const MAX_TRANSFER_BYTES = 2 * 1024 * 1024;
type TransferMode = "upsert" | "replace";
type SectionName = "settings" | "forums" | "groups" | "accesses" | "phrases";

interface SectionCount {
  received: number;
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

interface TransferPreview {
  dryRun: boolean;
  applied: boolean;
  mode: TransferMode;
  counts: Record<SectionName | "total", SectionCount>;
  blockers: string[];
  warnings: string[];
}

interface TransferBundle {
  format: "assembly-transfer";
  version: 1;
  exported_at: string;
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error || "Something went wrong.");
}

export default function SettingsTransfer() {
  const { t: tr, refreshPhrases } = useAssemblyI18n();
  const router = useRouter();
  const [mode, setMode] = useState<TransferMode>("upsert");
  const [bundle, setBundle] = useState<unknown | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const exportBundle = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await api<TransferBundle>("/api/assembly/transfer", { cache: "no-store" });
      const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `assembly-transfer-${data.exported_at.slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setMessage(tr("Assembly configuration exported."));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setMessage("");
    setPreview(null);
    setBundle(null);
    setFileName(file.name);
    if (file.size > MAX_TRANSFER_BYTES) {
      setError(tr("Assembly transfer files must be 2 MB or smaller."));
      return;
    }
    setBusy(true);
    try {
      const raw = await file.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_TRANSFER_BYTES) {
        setError(tr("Assembly transfer files must be 2 MB or smaller."));
        return;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid bundle");
      setBundle(parsed);
    } catch {
      setError(tr("The selected file must contain a JSON object."));
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (dryRun: boolean) => {
    if (!bundle || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<TransferPreview>("/api/assembly/transfer", {
        method: "POST",
        body: JSON.stringify({ bundle, mode, dryRun }),
      });
      setPreview(result);
      if (dryRun) {
        setMessage(tr("Dry run complete. No changes were made."));
      } else {
        setMessage(tr("Assembly configuration imported."));
        await refreshPhrases().catch(() => undefined);
        router.refresh();
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const sections: SectionName[] = ["settings", "forums", "groups", "accesses", "phrases"];

  return <>
    {error ? <Notice type="error">{error}</Notice> : null}
    {message ? <Notice type="success">{message}</Notice> : null}
    <Card title="Export Assembly configuration">
      <p className="text-sm text-rm-muted">{tr("The JSON bundle contains settings, forums, groups, access levels, and phrases. It never includes user accounts, email addresses, discussions, replies, or other private content.")}</p>
      <button type="button" className="rm-btn primary mt-4" data-testid="assembly-transfer-export" disabled={busy} onClick={() => void exportBundle()}>{tr("Export JSON bundle")}</button>
    </Card>
    <Card title="Import Assembly configuration" className="mt-4">
      <p className="text-sm text-rm-muted">{tr("Export and import require both Manage settings and Manage forums permissions.")}</p>
      <fieldset className="grid gap-3 mt-4">
        <legend className="px-1 mb-2 font-medium">{tr("Import behavior")}</legend>
        <label className="flex items-start gap-3 rounded border border-rm-border p-3">
          <input type="radio" name="assembly-transfer-mode" value="upsert" checked={mode === "upsert"} disabled={busy} onChange={() => { setMode("upsert"); setPreview(null); }} />
          <span><strong>{tr("Idempotent upsert")}</strong><span className="block text-sm text-rm-muted">{tr("Insert missing records and update matching ids or keys. Records not in the bundle are retained. Importing the same bundle again does not create duplicates.")}</span></span>
        </label>
        <label className="flex items-start gap-3 rounded border border-rm-border p-3">
          <input type="radio" name="assembly-transfer-mode" value="replace" checked={mode === "replace"} disabled={busy} onChange={() => { setMode("replace"); setPreview(null); }} />
          <span><strong>{tr("Clear and replace")}</strong><span className="block text-sm text-rm-muted">{tr("Remove current forums, groups, access levels, and phrases before inserting the bundle. This is blocked when forums contain discussions or replies, or member profiles use groups absent from the bundle.")}</span></span>
        </label>
      </fieldset>
      <label className="block mt-4">{tr("JSON bundle")}
        <input className="ry-input" data-testid="assembly-transfer-file" type="file" accept="application/json,.json" disabled={busy} onChange={(event) => { void chooseFile(event.target.files?.[0]); event.target.value = ""; }} />
      </label>
      {fileName ? <p className="text-xs text-rm-muted mt-2">{tr("Selected file")}: {fileName}</p> : null}
      <div className="flex gap-2 mt-4">
        <button type="button" className="rm-btn" data-testid="assembly-transfer-preview" disabled={busy || !bundle} onClick={() => void runImport(true)}>{tr("Validate and preview")}</button>
        <button type="button" className="rm-btn primary" data-testid="assembly-transfer-apply" disabled={busy || !bundle || !preview || preview.dryRun !== true || preview.mode !== mode || preview.blockers.length > 0} onClick={() => void runImport(false)}>{tr("Apply import")}</button>
      </div>
      <p className="text-xs text-rm-muted mt-3">{tr("Preview always performs a dry run and reports counts without changing data.")}</p>
    </Card>
    {preview ? <Card title={preview.dryRun ? "Dry-run counts" : "Import counts"} className="mt-4">
      {preview.blockers.length ? <Notice type="error"><strong>{tr("Import blocked")}</strong><ul className="list-disc pl-5 mt-2">{preview.blockers.map((blocker) => <li key={blocker}>{tr(blocker)}</li>)}</ul></Notice> : null}
      {preview.warnings.length ? <Notice type="warning"><ul className="list-disc pl-5">{preview.warnings.map((warning) => <li key={warning}>{tr(warning)}</li>)}</ul></Notice> : null}
      <div className="overflow-x-auto">
        <table className="rm-table" data-testid="assembly-transfer-counts">
          <thead><tr><th>{tr("Section")}</th><th>{tr("Received")}</th><th>{tr("Create")}</th><th>{tr("Update")}</th><th>{tr("Unchanged")}</th><th>{tr("Delete")}</th></tr></thead>
          <tbody>{sections.map((section) => <tr key={section} data-testid={`assembly-transfer-count-${section}`}>
            <td>{tr(section.charAt(0).toUpperCase() + section.slice(1))}</td>
            <td>{preview.counts[section].received}</td><td>{preview.counts[section].created}</td><td>{preview.counts[section].updated}</td><td>{preview.counts[section].unchanged}</td><td>{preview.counts[section].deleted}</td>
          </tr>)}<tr><td><strong>{tr("Total")}</strong></td><td><strong>{preview.counts.total.received}</strong></td><td><strong>{preview.counts.total.created}</strong></td><td><strong>{preview.counts.total.updated}</strong></td><td><strong>{preview.counts.total.unchanged}</strong></td><td><strong>{preview.counts.total.deleted}</strong></td></tr></tbody>
        </table>
      </div>
    </Card> : null}
  </>;
}
