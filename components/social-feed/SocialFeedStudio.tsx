"use client";

import { useState } from "react";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import { useSearchParams } from "next/navigation";
import { useSocialFeedData } from "./useSocialFeedData";

type Tab = "overview" | "feeds" | "sources" | "items" | "display" | "settings";
const TABS: Tab[] = ["overview", "feeds", "sources", "items", "display", "settings"];

export default function SocialFeedStudio() {
  const { t: tr } = useI18n();
  const params = useSearchParams();
  const initial = (params.get("tab") || "overview") as Tab;
  const [tab, setTab] = useState<Tab>(TABS.includes(initial) ? initial : "overview");
  const [flash, setFlash] = useState("");
  const [selectedFeed, setSelectedFeed] = useState<number | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const { data, loading, error, refresh, mutate } = useSocialFeedData();

  async function post(body: Record<string, unknown>, message: string) {
    try {
      const result = await mutate("/api/socialfeeds", body);
      setFlash(message);
      await refresh();
      return result;
    } catch (e) {
      setFlash(e instanceof Error ? e.message : "Unable to save.");
      return null;
    }
  }

  async function loadItems(feedId: number) {
    setSelectedFeed(feedId);
    try {
      const result = await fetch(`/api/socialfeeds?view=items&feedId=${feedId}`).then((r) => r.json());
      setItems(Array.isArray(result) ? result : []);
    } catch {
      setItems([]);
    }
  }

  async function createFeed() {
    const name = window.prompt("Feed name");
    if (!name) return;
    const result = await post({
      action: "save-feed",
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || `gallery-${Date.now()}`,
      name,
      title: name,
      layout: "grid",
      status: "published",
    }, "Feed created.");
    if (result?.id) await loadItems(Number(result.id));
  }

  async function createSource() {
    const label = window.prompt("Connection name");
    if (!label) return;
    const handle = window.prompt("Account handle", "") || "";
    await post({ action: "save-source", label, handle, kind: "profile" }, "Connection created.");
  }

  async function saveSection(section: string, patch: Record<string, unknown>) {
    const current = data.settings[section] || {};
    await post({ action: "save-settings", section, value: { ...current, ...patch } }, "Settings saved.");
  }

  return (
    <div className="rm-admin-page">
      <PageHeader title="Network Gallery" action={<button className="rm-btn primary" onClick={() => void refresh()}>{tr("Refresh")}</button>} />
      <nav className="ry-tabs flex gap-2 flex-wrap mb-4" aria-label="Gallery sections">
        {TABS.map((item) => <button key={item} className={`rm-btn small ${item === tab ? "primary" : ""}`} onClick={() => setTab(item)}>{tr(item)}</button>)}
      </nav>
      {flash && <Notice type={flash.toLowerCase().includes("unable") ? "error" : "success"}>{flash}</Notice>}
      {error && <Notice type="error">{error}</Notice>}
      {loading ? <Spinner label="Loading network gallery…" /> : (
        <div className="grid gap-4">
          {tab === "overview" && (
            <>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <Card title="Feeds"><strong className="text-2xl">{data.overview.analytics?.feeds ?? data.feeds.length}</strong></Card>
                <Card title="Media items"><strong className="text-2xl">{data.overview.analytics?.items ?? 0}</strong></Card>
                <Card title="Connections"><strong className="text-2xl">{data.overview.analytics?.sources ?? 0}</strong></Card>
                <Card title="Hidden items"><strong className="text-2xl">{data.overview.analytics?.hidden ?? 0}</strong></Card>
              </div>
              <Card title="Recent feed activity">
                {!data.log.length ? <EmptyState>{tr("No refresh activity yet.")}</EmptyState> : (
                  <table className="rm-table"><thead><tr><th>{tr("Feed")}</th><th>{tr("Status")}</th><th>{tr("Message")}</th><th>{tr("Time")}</th></tr></thead>
                    <tbody>{data.log.slice(0, 20).map((row) => <tr key={row.id}><td>{row.feed_id}</td><td>{row.status}</td><td>{row.message}</td><td>{row.created_at}</td></tr>)}</tbody></table>
                )}
              </Card>
            </>
          )}

          {tab === "feeds" && (
            <Card title="Feeds">
              <div className="flex justify-end mb-3"><button className="rm-btn primary small" onClick={() => void createFeed()}>{tr("New feed")}</button></div>
              <table className="rm-table"><thead><tr><th>{tr("Name")}</th><th>{tr("Slug")}</th><th>{tr("Layout")}</th><th>{tr("Items")}</th><th>{tr("Status")}</th><th>{tr("Actions")}</th></tr></thead>
                <tbody>{data.feeds.map((feed) => (
                  <tr key={feed.id}>
                    <td>{feed.name}</td><td><code>{feed.slug}</code></td><td>{feed.layout}</td><td>{feed.itemCount}</td><td>{feed.status}</td>
                    <td className="flex gap-2 flex-wrap">
                      <button className="rm-btn small" onClick={() => void loadItems(Number(feed.id))}>{tr("Media")}</button>
                      <button className="rm-btn small" onClick={() => void post({ action: "refresh-feed", id: feed.id }, "Feed refreshed.")}>{tr("Refresh")}</button>
                      <button className="rm-btn small" onClick={() => void post({ action: "duplicate-feed", id: feed.id }, "Feed duplicated.")}>{tr("Duplicate")}</button>
                      <button className="rm-btn small danger" onClick={() => { if (window.confirm("Delete this feed?")) void post({ action: "delete-feed", id: feed.id }, "Feed deleted."); }}>{tr("Delete")}</button>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </Card>
          )}

          {tab === "sources" && (
            <Card title="Connections">
              <div className="flex justify-end mb-3"><button className="rm-btn primary small" onClick={() => void createSource()}>{tr("New connection")}</button></div>
              <table className="rm-table"><thead><tr><th>{tr("Label")}</th><th>{tr("Handle")}</th><th>{tr("Kind")}</th><th>{tr("Status")}</th><th>{tr("Actions")}</th></tr></thead>
                <tbody>{data.sources.map((source) => (
                  <tr key={source.id}>
                    <td>{source.label}</td><td>{source.handle || "—"}</td><td>{source.kind}</td><td>{source.status}</td>
                    <td><button className="rm-btn small danger" onClick={() => { if (window.confirm("Delete this connection?")) void post({ action: "delete-source", id: source.id }, "Connection deleted."); }}>{tr("Delete")}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </Card>
          )}

          {tab === "items" && (
            <Card title="Media library">
              <label className="flex items-center gap-2 mb-3"><span className="text-sm">{tr("Feed")}</span>
                <select className="ry-input" value={selectedFeed || ""} onChange={(e) => void loadItems(Number(e.target.value))}>
                  <option value="">{tr("Choose a feed")}</option>
                  {data.feeds.map((feed) => <option key={feed.id} value={feed.id}>{feed.name}</option>)}
                </select>
              </label>
              {selectedFeed ? (
                <div className="grid gap-2 md:grid-cols-2">
                  {items.map((item) => (
                    <div key={item.id} className="flex items-center justify-between border border-rm-border rounded-lg p-3 gap-2">
                      <div><strong>{item.remote_id}</strong><p className="text-xs text-rm-muted">{item.caption?.slice(0, 80)}</p></div>
                      <div className="flex gap-2">
                        <button className="rm-btn small" onClick={() => void post({ action: "hide-item", id: item.id, hidden: !item.hidden }, item.hidden ? "Item restored." : "Item hidden.")}>{item.hidden ? tr("Restore") : tr("Hide")}</button>
                        <button className="rm-btn small danger" onClick={() => { if (window.confirm("Delete this item?")) void post({ action: "delete-item", id: item.id }, "Item deleted."); }}>{tr("Delete")}</button>
                      </div>
                    </div>
                  ))}
                  {!items.length && <EmptyState>{tr("No media records found.")}</EmptyState>}
                </div>
              ) : <EmptyState>{tr("Choose a feed to manage its media.")}</EmptyState>}
            </Card>
          )}

          {tab === "display" && (
            <Card title="Display rules">
              <div className="grid gap-3 md:grid-cols-2">
                {[["showOnDesktop", "Show on desktop"], ["showOnMobile", "Show on mobile"]].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!data.settings.display?.[key]} onChange={(e) => void saveSection("display", { [key]: e.target.checked ? 1 : 0 })} />
                    {tr(label)}
                  </label>
                ))}
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Included pages")}</span>
                  <input className="ry-input" defaultValue={(data.settings.display?.includePages || []).join(",")} onBlur={(e) => void saveSection("display", { includePages: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
                </label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Excluded pages")}</span>
                  <input className="ry-input" defaultValue={(data.settings.display?.excludePages || []).join(",")} onBlur={(e) => void saveSection("display", { excludePages: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
                </label>
              </div>
            </Card>
          )}

          {tab === "settings" && (
            <Card title="Gallery settings">
              <div className="grid gap-3 md:grid-cols-2">
                {[["backgroundCache", "Background cache"], ["disableResize", "Disable image proxy"], ["disableSandbox", "Allow custom code"], ["usageTracking", "Usage tracking"], ["preserveSettings", "Preserve settings on uninstall"]].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!data.settings.general?.[key]} onChange={(e) => void saveSection("general", { [key]: e.target.checked ? 1 : 0 })} />
                    {tr(label)}
                  </label>
                ))}
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Cache minutes")}</span>
                  <input className="ry-input" type="number" defaultValue={data.settings.general?.cacheMinutes ?? 60} onBlur={(e) => void saveSection("general", { cacheMinutes: Number(e.target.value) })} />
                </label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Custom CSS")}</span>
                  <textarea className="ry-input" rows={4} defaultValue={data.settings.general?.customCss || ""} onBlur={(e) => void saveSection("general", { customCss: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Custom JavaScript")}</span>
                  <textarea className="ry-input" rows={4} defaultValue={data.settings.general?.customJs || ""} onBlur={(e) => void saveSection("general", { customJs: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Require consent")}</span>
                  <input type="checkbox" checked={!!data.settings.access?.requireConsent} onChange={(e) => void saveSection("access", { requireConsent: e.target.checked ? 1 : 0 })} />
                </label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Consent label")}</span>
                  <input className="ry-input" defaultValue={data.settings.access?.consentLabel || ""} onBlur={(e) => void saveSection("access", { consentLabel: e.target.value })} />
                </label>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
