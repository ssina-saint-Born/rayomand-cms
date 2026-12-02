"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";

type Settings = {
  auto: boolean; level: number; stripMetadata: boolean; resize: boolean; maxWidth: number; maxHeight: number;
  preserveOriginal: boolean; backup: boolean; webp: boolean; avif: boolean; lazyLoad: boolean; lazyBackgrounds: boolean;
  cdnMode: boolean; restExposure: boolean; qualityJpeg: number; qualityWebp: number; qualityAvif: number;
};
type Stats = { totalImages: number; optimizedImages: number; totalSavedBytes: number; totalCurrentBytes: number; errorCount: number; unoptimizedCount: number; formatCounts: Record<string, number> };
type Asset = { id: number; filename: string; title: string; mime: string; size: number; original_bytes: number; current_bytes: number; optimized_at: string; error: string; formats: string; saved: number; optimized: boolean };
type Overview = { settings: Settings; stats: Stats; delivery: { loading: string; decoding: string; backgroundAttribute: string } };
type Tab = "overview" | "library" | "settings" | "delivery";

const INITIAL_SETTINGS: Settings = {
  auto: true, level: 0, stripMetadata: true, resize: false, maxWidth: 2560, maxHeight: 2560,
  preserveOriginal: false, backup: false, webp: true, avif: false, lazyLoad: false, lazyBackgrounds: true,
  cdnMode: false, restExposure: false, qualityJpeg: 82, qualityWebp: 80, qualityAvif: 60,
};

function bytes(value: number): string {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = Math.abs(value); let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  return `${size.toFixed(index ? 1 : 0)} ${units[index]}`;
}

export default function MediaCareStudio() {
  const { t: tr, locale } = useI18n();
  const [tab, setTab] = useState<Tab>("overview");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [settings, setSettings] = useState<Settings>(INITIAL_SETTINGS);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);

  const loadOverview = useCallback(async () => {
    const data = await api<Overview>("/api/media-care/overview");
    setOverview(data); setSettings(data.settings);
  }, []);
  const loadAssets = useCallback(async () => {
    const data = await api<Asset[]>(`/api/media-care/assets?q=${encodeURIComponent(search)}`);
    setAssets(data);
  }, [search]);

  useEffect(() => { loadOverview().catch((e) => setMessage({ type: "error", text: String(e.message || e) })); }, [loadOverview]);
  useEffect(() => { if (tab === "library") loadAssets().catch((e) => setMessage({ type: "error", text: String(e.message || e) })); }, [tab, loadAssets]);

  const run = async (path: string, body: unknown, success: string) => {
    setBusy(true); setMessage(null);
    try {
      const result = await api<Record<string, unknown>>(path, { method: "POST", body: JSON.stringify(body ?? {}) });
      setMessage({ type: "success", text: tr(success) + (result.saved !== undefined ? ` · ${bytes(Number(result.savedBytes ?? result.saved ?? 0))}` : "") });
      await Promise.all([loadOverview(), loadAssets()]);
    } catch (error) {
      setMessage({ type: "error", text: error instanceof Error ? error.message : String(error) });
    } finally { setBusy(false); }
  };

  const saveSettings = async () => {
    setBusy(true);
    try {
      await api("/api/media-care/settings", { method: "POST", body: JSON.stringify(settings) });
      setMessage({ type: "success", text: tr("Settings saved") });
      await loadOverview();
    } catch (error) { setMessage({ type: "error", text: error instanceof Error ? error.message : String(error) }); }
    finally { setBusy(false); }
  };

  const toggle = (key: keyof Settings, value: boolean) => setSettings((previous) => ({ ...previous, [key]: value }));
  const tabs: Array<[Tab, string]> = [["overview", "Overview"], ["library", "Image library"], ["settings", "Settings"], ["delivery", "Delivery"]];

  return (
    <div className="rm-admin-page" data-testid="media-care">
      <PageHeader title="Media Care" action={<button className="rm-btn primary" disabled={busy} onClick={() => run("/api/media-care/optimize", {}, "Optimization finished")}>{busy ? tr("Working…") : tr("Optimize all")}</button>} />
      {message && <Notice type={message.type}>{message.text}</Notice>}
      <div className="flex gap-2 flex-wrap my-4" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`rm-btn ${tab === id ? "primary" : ""}`}>{tr(label)}</button>
        ))}
      </div>

      {!overview ? <Spinner /> : tab === "overview" ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {[
            ["Images", overview.stats.totalImages], ["Optimized", overview.stats.optimizedImages],
            ["Needs attention", overview.stats.unoptimizedCount], ["Space saved", bytes(overview.stats.totalSavedBytes)],
            ["Errors", overview.stats.errorCount], ["WebP copies", overview.stats.formatCounts.webp || 0],
            ["AVIF copies", overview.stats.formatCounts.avif || 0], ["Current size", bytes(overview.stats.totalCurrentBytes)],
          ].map(([label, value]) => <Card key={String(label)} title={tr(String(label))}>
            <div className="text-2xl font-semibold text-rm-dark" data-testid={`stat-${String(label).toLowerCase().replace(/\s+/g, "-")}`}>{String(value)}</div>
          </Card>)}
          <div className="md:col-span-2 xl:col-span-4 flex gap-2 flex-wrap">
            <button className="rm-btn" disabled={busy} onClick={() => run("/api/media-care/scan", {}, "Library scan complete")}>{tr("Scan library")}</button>
            <button className="rm-btn" disabled={busy} onClick={() => run("/api/media-care/optimize", { force: true }, "Re-optimization finished")}>{tr("Re-optimize everything")}</button>
          </div>
        </div>
      ) : tab === "library" ? (
        <Card title="Image library">
          <div className="flex gap-2 mb-3">
            <input className="rm-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={tr("Search images")} aria-label={tr("Search images")}/>
          </div>
          {assets.length === 0 ? <EmptyState>{tr("No images found")}</EmptyState> : (
            <div className="overflow-x-auto"><table className="rm-table w-full" data-testid="asset-table">
              <thead><tr><th>{tr("Image")}</th><th>{tr("Status")}</th><th>{tr("Before")}</th><th>{tr("After")}</th><th>{tr("Saved")}</th><th>{tr("Formats")}</th><th>{tr("Actions")}</th></tr></thead>
              <tbody>{assets.map((asset) => <tr key={asset.id}>
                <td>{asset.title || asset.filename}</td>
                <td>{asset.optimized ? tr("Optimized") : asset.error ? tr("Error") : tr("Pending")}</td>
                <td>{bytes(Number(asset.original_bytes || asset.size))}</td>
                <td>{bytes(Number(asset.current_bytes || asset.size))}</td>
                <td>{bytes(Math.max(0, Number(asset.saved || 0)))}</td>
                <td>{asset.formats || "—"}</td>
                <td className="flex gap-2">
                  <button className="rm-btn small" disabled={busy} onClick={() => run("/api/media-care/optimize", { mediaId: asset.id }, "Image optimized")}>{tr("Optimize")}</button>
                  <button className="rm-btn small" disabled={busy} onClick={() => run("/api/media-care/restore", { mediaId: asset.id }, "Original restored")}>{tr("Restore")}</button>
                </td>
              </tr>)}</tbody>
            </table></div>
          )}
        </Card>
      ) : tab === "settings" ? (
        <Card title="Optimization settings">
          <div className="grid gap-4 md:grid-cols-2">
            {([
              ["auto", "Automatic optimization"], ["stripMetadata", "Strip metadata"], ["resize", "Limit dimensions"],
              ["preserveOriginal", "Keep original dimensions"], ["backup", "Keep restore copies"], ["webp", "Create WebP copies"],
              ["avif", "Create AVIF copies"], ["lazyLoad", "Defer image loading"], ["lazyBackgrounds", "Defer background images"],
              ["cdnMode", "Use asset URLs from the site address"], ["restExposure", "Expose optimized URLs in REST"],
            ] as Array<[keyof Settings, string]>).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={!!settings[key]} onChange={(event) => toggle(key, event.target.checked)} aria-label={tr(label)}/>
                <span>{tr(label)}</span>
              </label>
            ))}
            <label>{tr("Compression level")}
              <select className="rm-input mt-1" value={settings.level} onChange={(event) => setSettings({ ...settings, level: Number(event.target.value) })}>
                <option value={0}>{tr("Balanced")}</option><option value={1}>{tr("Strong")}</option><option value={2}>{tr("Maximum")}</option>
              </select>
            </label>
            <label>{tr("Maximum width")}<input className="rm-input mt-1" type="number" min={0} value={settings.maxWidth} onChange={(event) => setSettings({ ...settings, maxWidth: Number(event.target.value) })}/></label>
            <label>{tr("Maximum height")}<input className="rm-input mt-1" type="number" min={0} value={settings.maxHeight} onChange={(event) => setSettings({ ...settings, maxHeight: Number(event.target.value) })}/></label>
            {(["qualityJpeg", "qualityWebp", "qualityAvif"] as const).map((key) => (
              <label key={key}>{tr(key === "qualityJpeg" ? "JPEG quality" : key === "qualityWebp" ? "WebP quality" : "AVIF quality")}
                <input className="rm-input mt-1" type="number" min={1} max={100} value={settings[key]} onChange={(event) => setSettings({ ...settings, [key]: Number(event.target.value) })}/>
              </label>
            ))}
          </div>
          <button className="rm-btn primary mt-4" disabled={busy} onClick={saveSettings}>{tr("Save settings")}</button>
        </Card>
      ) : (
        <Card title="Delivery">
          <p className="text-rm-muted mb-3">{tr("Applies to public image rendering when enabled.")}</p>
          <table className="rm-table w-full"><tbody>
            <tr><th>{tr("Loading")}</th><td><code>{overview.delivery.loading}</code></td></tr>
            <tr><th>{tr("Decoding")}</th><td><code>{overview.delivery.decoding}</code></td></tr>
            <tr><th>{tr("Background attribute")}</th><td><code>{overview.delivery.backgroundAttribute}</code></td></tr>
            <tr><th>{tr("Interface language")}</th><td>{locale.toUpperCase()}</td></tr>
          </tbody></table>
          <button className="rm-btn mt-4" disabled={busy} onClick={() => run("/api/media-care/restore", { mediaId: 0, purgeFormats: true }, "Generated formats removed")}>{tr("Remove generated formats for a selected image from the library tab")}</button>
        </Card>
      )}
    </div>
  );
}
