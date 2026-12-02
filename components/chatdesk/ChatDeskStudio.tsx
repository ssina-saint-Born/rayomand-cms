"use client";

import { useState } from "react";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import { useSearchParams } from "next/navigation";
import { useChatDeskData } from "./useChatDeskData";

type Tab = "overview" | "agents" | "widget" | "links" | "analytics";
const TABS: Tab[] = ["overview", "agents", "widget", "links", "analytics"];

export default function ChatDeskStudio() {
  const { t: tr } = useI18n();
  const params = useSearchParams();
  const initial = (params.get("tab") || "overview") as Tab;
  const [tab, setTab] = useState<Tab>(TABS.includes(initial) ? initial : "overview");
  const [flash, setFlash] = useState("");
  const { data, loading, error, refresh, mutate } = useChatDeskData();
  const widget = data.settings?.widget || {};
  const commerce = data.settings?.commerce || {};

  async function post(body: Record<string, unknown>, message: string) {
    try {
      await mutate(body);
      setFlash(message);
    } catch (e) {
      setFlash(e instanceof Error ? e.message : "Unable to save.");
    }
  }

  async function createAgent() {
    const name = window.prompt("Agent name");
    const channel = window.prompt("Phone number or group URL");
    if (!name || !channel) return;
    await post({ action: "save-agent", name, channel_value: channel, is_active: 1, show_on_widget: 1 }, "Agent created.");
  }

  async function saveWidget(patch: Record<string, any>) {
    await post({ action: "save-settings", section: "widget", value: { ...widget, ...patch } }, "Widget settings saved.");
  }

  async function saveCommerce(patch: Record<string, any>) {
    await post({ action: "save-settings", section: "commerce", value: { ...commerce, ...patch } }, "Commerce settings saved.");
  }

  return (
    <div className="rm-admin-page">
      <PageHeader title="Chat Desk" action={<button className="rm-btn primary" onClick={() => void refresh()}>{tr("Refresh")}</button>} />
      <nav className="ry-tabs flex gap-2 flex-wrap mb-4" aria-label="Chat desk sections">
        {TABS.map((item) => <button key={item} className={`rm-btn small ${item === tab ? "primary" : ""}`} onClick={() => setTab(item)}>{tr(item)}</button>)}
      </nav>
      {flash && <Notice type={flash.toLowerCase().includes("unable") ? "error" : "success"}>{flash}</Notice>}
      {error && <Notice type="error">{error}</Notice>}
      {loading ? <Spinner label="Loading chat desk…" /> : (
        <div className="grid gap-4">
          {tab === "overview" && (
            <div className="grid gap-3 md:grid-cols-3">
              <Card title="Agents"><strong className="text-2xl">{data.analytics?.agents ?? 0}</strong></Card>
              <Card title="Active agents"><strong className="text-2xl">{data.analytics?.active ?? 0}</strong></Card>
              <Card title="Click events"><strong className="text-2xl">{data.analytics?.events ?? 0}</strong></Card>
            </div>
          )}

          {tab === "agents" && (
            <Card title="Agents">
              <div className="flex justify-end mb-3"><button className="rm-btn primary small" onClick={() => void createAgent()}>{tr("New agent")}</button></div>
              {!data.agents?.length ? <EmptyState>{tr("No agents yet.")}</EmptyState> : (
                <table className="rm-table"><thead><tr><th>{tr("Name")}</th><th>{tr("Channel")}</th><th>{tr("Widget")}</th><th>{tr("Product")}</th><th>{tr("Active")}</th><th>{tr("Actions")}</th></tr></thead>
                  <tbody>{data.agents.map((agent: any) => (
                    <tr key={agent.id}>
                      <td>{agent.name}<div className="text-xs text-rm-muted">{agent.role_title}</div></td>
                      <td>{agent.channel_value}</td>
                      <td>{agent.show_on_widget ? tr("Yes") : tr("No")}</td>
                      <td>{agent.show_on_product ? tr("Yes") : tr("No")}</td>
                      <td>{agent.is_active ? tr("Active") : tr("Off")}</td>
                      <td className="flex gap-2 flex-wrap">
                        <button className="rm-btn small" onClick={() => void post({ action: "save-agent", ...agent, is_active: agent.is_active ? 0 : 1 }, "Agent updated.")}>{agent.is_active ? tr("Disable") : tr("Enable")}</button>
                        <button className="rm-btn small danger" onClick={() => { if (window.confirm("Delete this agent?")) void post({ action: "delete-agent", id: agent.id }, "Agent deleted."); }}>{tr("Delete")}</button>
                      </td>
                    </tr>
                  ))}</tbody></table>
              )}
            </Card>
          )}

          {tab === "widget" && (
            <Card title="Widget settings">
              <div className="grid gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Title")}</span><input className="ry-input" defaultValue={widget.style?.title || ""} onBlur={(e) => void saveWidget({ style: { ...widget.style, title: e.target.value } })} /></label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Response text")}</span><input className="ry-input" defaultValue={widget.style?.responseText || ""} onBlur={(e) => void saveWidget({ style: { ...widget.style, responseText: e.target.value } })} /></label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Launcher label")}</span><input className="ry-input" defaultValue={widget.style?.launcherLabel || ""} onBlur={(e) => void saveWidget({ style: { ...widget.style, launcherLabel: e.target.value } })} /></label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Position")}</span>
                  <select className="ry-input" defaultValue={widget.style?.position || "right"} onChange={(e) => void saveWidget({ style: { ...widget.style, position: e.target.value } })}><option value="right">right</option><option value="left">left</option></select>
                </label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!widget.style?.showConsent} onChange={(e) => void saveWidget({ style: { ...widget.style, showConsent: e.target.checked } })} />{tr("Require consent before chat")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!widget.style?.showLauncherLabel} onChange={(e) => void saveWidget({ style: { ...widget.style, showLauncherLabel: e.target.checked } })} />{tr("Show launcher label")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!commerce.enabled} onChange={(e) => void saveCommerce({ enabled: e.target.checked })} />{tr("Show on product pages")}</label>
              </div>
            </Card>
          )}

          {tab === "links" && (
            <Card title="Link and analytics settings">
              <div className="grid gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Desktop link mode")}</span><select className="ry-input" defaultValue={widget.links?.desktopMode || "web"} onChange={(e) => void saveWidget({ links: { ...widget.links, desktopMode: e.target.value } })}><option value="web">web</option><option value="app">app</option><option value="auto">auto</option></select></label>
                <label className="flex flex-col gap-1"><span className="text-sm">{tr("Mobile link mode")}</span><select className="ry-input" defaultValue={widget.links?.mobileMode || "app"} onChange={(e) => void saveWidget({ links: { ...widget.links, mobileMode: e.target.value } })}><option value="app">app</option><option value="web">web</option><option value="auto">auto</option></select></label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!widget.links?.openInNewTab} onChange={(e) => void saveWidget({ links: { ...widget.links, openInNewTab: e.target.checked } })} />{tr("Open in new tab")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!widget.analytics?.enabledGoogle} onChange={(e) => void saveWidget({ analytics: { ...widget.analytics, enabledGoogle: e.target.checked } })} />{tr("Google Analytics event")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!widget.analytics?.enabledFacebook} onChange={(e) => void saveWidget({ analytics: { ...widget.analytics, enabledFacebook: e.target.checked } })} />{tr("Facebook Pixel event")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!widget.analytics?.enabledGa4} onChange={(e) => void saveWidget({ analytics: { ...widget.analytics, enabledGa4: e.target.checked } })} />{tr("GA4 / dataLayer event")}</label>
              </div>
            </Card>
          )}

          {tab === "analytics" && (
            <Card title="Analytics summary">
              <p className="text-sm text-rm-muted">Click events are recorded through the public widget endpoint. Use this section to monitor agent usage and event volume.</p>
              <div className="grid gap-3 md:grid-cols-3 mt-4">
                <Card title="Agents"><strong className="text-xl">{data.analytics?.agents ?? 0}</strong></Card>
                <Card title="Active"><strong className="text-xl">{data.analytics?.active ?? 0}</strong></Card>
                <Card title="Events"><strong className="text-xl">{data.analytics?.events ?? 0}</strong></Card>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
