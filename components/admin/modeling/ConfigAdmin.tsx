"use client";

import { useI18n } from "@/components/LanguageProvider";
import { apiFetch } from "@/lib/client";
import { useCallback, useEffect, useRef, useState } from "react";

interface Snapshot {
  id: number;
  label: string;
  created_at: string;
  summary?: { redacted?: number };
}

interface DiffEntry {
  path: string;
  kind: "created" | "updated" | "deleted";
  before?: unknown;
  after?: unknown;
}

interface Operation {
  order: number;
  section: string;
  action: string;
  key: string;
  dependsOn: string[];
}

interface ConfigResult {
  diff: DiffEntry[];
  operations?: Operation[];
  applied?: { created: string[]; updated: string[]; deleted: string[] };
  dryRun?: boolean;
  warnings?: string[];
  preservedSecrets?: string[];
  redaction?: { count: number };
}

type ConfigImportMode = "merge" | "sync";

export function configFileRequest(mode: ConfigImportMode, manifest: unknown, dryRun: boolean) {
  const endpoint = mode === "sync" ? "sync" : "import";
  return {
    url: `/api/modeling/config/${endpoint}`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, mode, ...(dryRun ? { dryRun: true } : {}) }),
    },
  };
}

export default function ConfigAdmin() {
  const { t: tr } = useI18n();
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ConfigImportMode>("merge");
  const [pendingManifest, setPendingManifest] = useState<unknown | null>(null);
  const [pendingName, setPendingName] = useState("");
  const [result, setResult] = useState<{ title: string; data: ConfigResult } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  const request = useCallback(async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const response = await apiFetch(url, init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || tr("Failed"));
    return data as T;
  }, [tr]);

  const load = useCallback(async () => {
    try {
      const data = await request<{ items?: Snapshot[] }>("/api/modeling/config/snapshots");
      setSnapshots(data.items || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Failed"));
    }
  }, [request]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (pendingManifest === null) return;
    let cancelled = false;
    const previewRequest = configFileRequest(mode, pendingManifest, true);
    setBusy(true); setError(""); setNotice(""); setResult(null);
    void request<ConfigResult>(previewRequest.url, previewRequest.init).then((preview) => {
      if (!cancelled) setResult({ title: mode === "sync" ? tr("Sync preview") : tr("Import preview"), data: preview });
    }).catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : tr("Import failed"));
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [mode, pendingManifest, request, tr]);

  function showResult(title: string, data: ConfigResult) {
    setResult({ title, data });
  }

  async function exportSnapshot() {
    setBusy(true); setError(""); setNotice("");
    try {
      await request("/api/modeling/config/snapshots", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: label || "snapshot" }),
      });
      setLabel("");
      setNotice(tr("Snapshot exported."));
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Failed")); }
    finally { setBusy(false); }
  }

  async function downloadConfig() {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/modeling/config/export");
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || tr("Export failed"));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `config-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice(tr("Configuration exported with secrets redacted."));
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Export failed")); }
    finally { setBusy(false); }
  }

  async function selectFile(file?: File) {
    if (!file) return;
    setBusy(true); setError(""); setNotice(""); setResult(null);
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error(tr("Configuration file is too large."));
      const manifest: unknown = JSON.parse(await file.text());
      setPendingManifest(manifest);
      setPendingName(file.name);
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Import failed")); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ""; }
  }

  async function compareSnapshot(id: number) {
    setBusy(true); setError(""); setNotice("");
    try {
      const comparison = await request<ConfigResult>(`/api/modeling/config/snapshots/${id}/compare`, { method: "POST" });
      showResult(tr("Config diff"), comparison);
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Failed")); }
    finally { setBusy(false); }
  }

  async function previewSnapshot(id: number) {
    setBusy(true); setError(""); setNotice("");
    try {
      const preview = await request<ConfigResult>(`/api/modeling/config/snapshots/${id}/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, dryRun: true }),
      });
      showResult(mode === "sync" ? tr("Sync preview") : tr("Import preview"), preview);
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Import failed")); }
    finally { setBusy(false); }
  }

  function confirmSync(): boolean {
    return mode !== "sync" || window.confirm(tr("Sync mode removes active configuration omitted by the manifest. Languages and translations are preserved. Continue?"));
  }

  async function applySnapshot(id: number) {
    if (!confirmSync()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const imported = await request<ConfigResult>(`/api/modeling/config/snapshots/${id}/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      showResult(tr("Import complete"), imported);
      setNotice(tr("Configuration imported."));
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Import failed")); }
    finally { setBusy(false); }
  }

  async function applyFile() {
    if (!pendingManifest || !confirmSync()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const importRequest = configFileRequest(mode, pendingManifest, false);
      const imported = await request<ConfigResult>(importRequest.url, importRequest.init);
      setPendingManifest(null); setPendingName("");
      showResult(tr("Import complete"), imported);
      setNotice(tr("Configuration imported."));
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Import failed")); }
    finally { setBusy(false); }
  }

  async function remove(id: number) {
    if (!window.confirm(tr("Delete this snapshot?"))) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await request(`/api/modeling/config/snapshots/${id}`, { method: "DELETE" });
      setNotice(tr("Snapshot deleted."));
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Failed")); }
    finally { setBusy(false); }
  }

  const diff = result?.data.diff || [];
  const created = diff.filter((entry) => entry.kind === "created").length;
  const updated = diff.filter((entry) => entry.kind === "updated").length;
  const deleted = diff.filter((entry) => entry.kind === "deleted").length;

  return (
    <div className="p-6 max-w-5xl">
      <h1 className="text-xl font-bold mb-2">{tr("Configuration Snapshots")}</h1>
      <p className="text-sm text-gray-600 mb-5">{tr("Export, compare and synchronize native configuration. Existing languages and translations are preserved.")}</p>

      <section className="border rounded p-4 mb-6">
        <h2 className="font-semibold mb-3">{tr("Export snapshot")}</h2>
        <div className="flex flex-wrap gap-2">
          <input className="border rounded px-3 py-2" placeholder={tr("Snapshot label")} value={label} onChange={(event) => setLabel(event.target.value)} />
          <button disabled={busy} className="bg-blue-600 text-white rounded px-4 py-2 disabled:opacity-50" onClick={exportSnapshot}>{tr("Export snapshot")}</button>
          <button disabled={busy} className="bg-gray-700 text-white rounded px-4 py-2 disabled:opacity-50" onClick={downloadConfig}>{tr("Download JSON")}</button>
        </div>
      </section>

      <section className="border rounded p-4 mb-6">
        <h2 className="font-semibold mb-3">{tr("Import JSON")}</h2>
        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileInput} type="file" accept="application/json,.json" disabled={busy} onChange={(event) => void selectFile(event.target.files?.[0])} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={mode === "sync"} onChange={(event) => setMode(event.target.checked ? "sync" : "merge")} />
            {tr("Sync mode (remove missing configuration)")}
          </label>
        </div>
        {pendingManifest !== null && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-sm" dir="ltr">{pendingName}</span>
            <button disabled={busy} className="bg-green-700 text-white rounded px-4 py-2 disabled:opacity-50" onClick={applyFile}>{tr("Apply import")}</button>
            <button disabled={busy} className="text-gray-600 text-sm" onClick={() => { setPendingManifest(null); setPendingName(""); setResult(null); }}>{tr("Cancel")}</button>
          </div>
        )}
      </section>

      {error && <div ref={errorRef} role="alert" className="text-red-600 mb-4">{error}</div>}
      {notice && <div role="status" className="text-green-700 mb-4">{notice}</div>}

      {result && (
        <section className="border rounded p-4 mb-6">
          <div className="flex items-center justify-between gap-3 mb-2">
            <h2 className="font-semibold">{result.title}</h2>
            <button className="text-gray-500 text-sm" onClick={() => setResult(null)}>{tr("Close")}</button>
          </div>
          <div className="text-sm mb-2">{tr("created: {0}, updated: {1}, deleted: {2}", { "0": created, "1": updated, "2": deleted })}</div>
          {!!result.data.redaction?.count && <div className="text-sm text-gray-600 mb-2">{tr("Redacted secrets: {0}", { "0": result.data.redaction.count })}</div>}
          {!!result.data.preservedSecrets?.length && <div className="text-sm text-gray-600 mb-2">{tr("Preserved existing secrets: {0}", { "0": result.data.preservedSecrets.length })}</div>}
          {result.data.warnings?.map((warning) => <div key={warning} className="text-amber-700 text-sm mb-2">{warning}</div>)}
          {!!result.data.operations?.length && (
            <details className="mb-3">
              <summary className="cursor-pointer text-sm">{tr("Dependency-aware sync plan")} ({result.data.operations.length})</summary>
              <ol className="mt-2 text-xs space-y-1">
                {result.data.operations.slice(0, 100).map((operation) => (
                  <li key={`${operation.order}-${operation.section}-${operation.action}-${operation.key}`} dir="ltr">
                    {operation.order}. {operation.section} · {operation.action} · {operation.key}
                    {operation.dependsOn.length > 0 && <span className="text-gray-500"> ← {operation.dependsOn.join(", ")}</span>}
                  </li>
                ))}
              </ol>
              {result.data.operations.length > 100 && (
                <div className="text-xs text-gray-500 mt-1">{tr("Showing {0}–{1} of {2}", { "0": 1, "1": 100, "2": result.data.operations.length })}</div>
              )}
            </details>
          )}
          {diff.length === 0 ? <p className="text-sm text-gray-600">{tr("No configuration changes.")}</p> : (
            <>
              <ul className="divide-y max-h-96 overflow-auto text-sm">
                {diff.slice(0, 200).map((entry, index) => {
                  const retained = mode === "merge" && entry.kind === "deleted";
                  return (
                    <li key={`${entry.path}-${index}`} className="py-2 flex gap-3">
                      <span className={retained ? "text-gray-500" : entry.kind === "deleted" ? "text-red-600" : entry.kind === "created" ? "text-green-700" : "text-amber-700"}>
                        {tr(entry.kind)}{retained ? ` — ${tr("preserved")}` : ""}
                      </span>
                      <code className="break-all" dir="ltr">{entry.path}</code>
                    </li>
                  );
                })}
              </ul>
              {diff.length > 200 && (
                <div className="text-xs text-gray-500 mt-1">{tr("Showing {0}–{1} of {2}", { "0": 1, "1": 200, "2": diff.length })}</div>
              )}
            </>
          )}
        </section>
      )}

      <h2 className="font-semibold mb-3">{tr("Saved snapshots")}</h2>
      <ul className="space-y-2">
        {snapshots.map((snapshot) => (
          <li key={snapshot.id} className="border rounded p-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-medium">{snapshot.label}</div>
              <div className="text-sm text-gray-500">{tr("id #{0}", { "0": snapshot.id })} · {snapshot.created_at}</div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button disabled={busy} className="bg-gray-700 text-white rounded px-3 py-1 text-sm disabled:opacity-50" onClick={() => compareSnapshot(snapshot.id)}>{tr("Compare")}</button>
              <button disabled={busy} className="bg-blue-700 text-white rounded px-3 py-1 text-sm disabled:opacity-50" onClick={() => previewSnapshot(snapshot.id)}>{tr("Preview")}</button>
              <button disabled={busy} className="bg-green-700 text-white rounded px-3 py-1 text-sm disabled:opacity-50" onClick={() => applySnapshot(snapshot.id)}>{tr("Import")}</button>
              <button disabled={busy} className="text-red-600 text-sm disabled:opacity-50" onClick={() => remove(snapshot.id)}>{tr("Delete")}</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
