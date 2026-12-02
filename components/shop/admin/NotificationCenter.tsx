"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Spinner, EmptyState } from "@/components/admin/ui";
import { ShopHeader, ErrorNote, OkNote, fmtDateTime } from "./shared";

const LEVEL_META: Record<string, { bg: string; fg: string; label: string }> = {
    info: { bg: "#eef2f7", fg: "#3c5470", label: "Info" },
    warning: { bg: "#fdf3e2", fg: "#8a5a12", label: "Warning" },
    critical: { bg: "#fbe9e7", fg: "#975953", label: "Critical" },
};

export default function NotificationCenter() {
    const { t: tr, locale } = useI18n();
    const [items, setItems] = useState<any[] | null>(null);
    const [unread, setUnread] = useState(0);
    const [error, setError] = useState("");
    const [ok, setOk] = useState("");
    const [form, setForm] = useState({ title: "", body: "", level: "info", user_id: "", url: "" });
    const [sending, setSending] = useState(false);

    async function load() {
        setError("");
        try {
            const d = await api<any>("/api/commerce/notifications?limit=150");
            setItems(d.notifications || []);
            setUnread(d.unread || 0);
        } catch (e: any) {
            setError(e.message);
        }
    }
    useEffect(() => { load(); }, []);

    async function send(e: React.FormEvent) {
        e.preventDefault();
        setSending(true); setError(""); setOk("");
        try {
            await api("/api/commerce/notifications", {
                method: "POST",
                body: JSON.stringify({ ...form, user_id: form.user_id ? Number(form.user_id) : undefined }),
            });
            setOk("Notification sent.");
            setForm({ title: "", body: "", level: "info", user_id: "", url: "" });
            load();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setSending(false);
        }
    }
    async function markAll() {
        try {
            const d = await api<any>("/api/commerce/notifications", { method: "PATCH", body: JSON.stringify({}) });
            setUnread(d.unread || 0);
            load();
        } catch (e: any) { setError(e.message); }
    }
    async function remove(id: number) {
        try {
            await api(`/api/commerce/notifications?id=${id}`, { method: "DELETE" });
            load();
        } catch (e: any) { setError(e.message); }
    }

    return (<div>
      <ShopHeader
        title={tr("Notifications")}
        sub={tr("Broadcasts and account events delivered to customers and the mobile app.")}
        action={<div className="flex items-center gap-2">
          {unread > 0 && <span className="text-xs font-bold text-rm-muted">{unread} {tr("unread")}</span>}
          <button className="rm-btn rm-btn-secondary" onClick={markAll} disabled={!unread}>{tr("Mark all read")}</button>
          <button className="rm-btn rm-btn-secondary" onClick={load}>{tr("Refresh")}</button>
        </div>}/>

      <div className="grid lg:grid-cols-3 gap-4">
        <form onSubmit={send} className="rm-admin-card p-4 space-y-3 lg:col-span-1 self-start">
          <h2 className="font-semibold text-sm text-rm-dark">{tr("New notification")}</h2>
          <label className="block">
            <span className="text-xs text-rm-muted">{tr("Title")}</span>
            <input className="rm-input mt-1" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={3}/>
          </label>
          <label className="block">
            <span className="text-xs text-rm-muted">{tr("Message")}</span>
            <textarea className="rm-input mt-1" rows={4} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })}/>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs text-rm-muted">{tr("Level")}</span>
              <select className="rm-input mt-1" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
                <option value="info">{tr("Info")}</option>
                <option value="warning">{tr("Warning")}</option>
                <option value="critical">{tr("Critical")}</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-rm-muted">{tr("User ID (blank = all)")}</span>
              <input className="rm-input mt-1" inputMode="numeric" value={form.user_id} onChange={(e) => setForm({ ...form, user_id: e.target.value })}/>
            </label>
          </div>
          <label className="block">
            <span className="text-xs text-rm-muted">{tr("Link (optional)")}</span>
            <input className="rm-input mt-1" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="/account"/>
          </label>
          <button className="rm-btn rm-btn-primary w-full" disabled={sending}>{sending ? tr("Sending…") : tr("Send notification")}</button>
        </form>

        <div className="lg:col-span-2 space-y-3">
          <ErrorNote error={error}/>
          <OkNote msg={ok}/>
          {items === null ? <Spinner label={tr("Loading notifications…")}/> : items.length === 0
            ? <EmptyState><div><strong>{tr("No notifications yet.")}</strong><p className="text-sm text-rm-muted mt-1">{tr("Send an announcement or wait for account events to arrive.")}</p></div></EmptyState>
            : (<div className="rm-admin-card divide-y divide-rm-border">
              {items.map((n: any) => {
                const m = LEVEL_META[n.level] || LEVEL_META.info;
                return (<div key={n.id} className="p-4 flex gap-3 items-start">
                    <span className="mt-1 w-2 h-2 rounded-full flex-shrink-0" style={{ background: m.fg, opacity: n.read_at ? 0.25 : 1 }}/>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full" style={{ background: m.bg, color: m.fg }}>{tr(m.label)}</span>
                        <span className="font-semibold text-sm text-rm-dark truncate">{tr(n.title)}</span>
                        {!n.read_at && <span className="text-[10px] font-bold text-rm-blue">{tr("new")}</span>}
                      </div>
                      {n.body && <p className="text-sm text-rm-muted mt-1">{tr(n.body)}</p>}
                      <p className="text-[11px] text-rm-muted mt-1">
                        {fmtDateTime(n.created_at, locale)} · {n.user_id ? `${tr("User")} #${n.user_id}` : tr("Broadcast")}
                        {n.kind ? ` · ${n.kind}` : ""}
                      </p>
                    </div>
                    <button className="text-xs text-rm-muted hover:text-rm-red" onClick={() => remove(n.id)} aria-label={tr("Delete")}>×</button>
                  </div>);
              })}
            </div>)}
        </div>
      </div>
    </div>);
}
