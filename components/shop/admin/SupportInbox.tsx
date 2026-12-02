"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Spinner, EmptyState } from "@/components/admin/ui";
import { ShopHeader, StatusBadge, fmtDateTime, ErrorNote, OkNote } from "./shared";

const STATUS_TABS = ["open", "pending", "resolved", "closed", "any"];

export default function SupportInbox() {
    const { t: tr, locale } = useI18n();
    const [items, setItems] = useState<any[] | null>(null);
    const [status, setStatus] = useState("open");
    const [search, setSearch] = useState("");
    const [openCount, setOpenCount] = useState(0);
    const [unreadCount, setUnreadCount] = useState(0);
    const [staff, setStaff] = useState<any[]>([]);
    const [active, setActive] = useState<any | null>(null);
    const [reply, setReply] = useState("");
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [busy, setBusy] = useState(false);

    async function load() {
        setError("");
        try {
            const q = new URLSearchParams({ status, per_page: "50" });
            if (search.trim()) q.set("search", search.trim());
            const d = await api<{ items: any[]; open_count: number; unread_count: number; staff: any[] }>(`/api/commerce/tickets?${q}`);
            setItems(d.items);
            setOpenCount(d.open_count);
            setUnreadCount(d.unread_count);
            setStaff(d.staff);
        }
        catch (e: any) {
            setError(e.message);
            setItems([]);
        }
    }
    useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);

    async function openTicket(id: number) {
        setError(""); setMsg("");
        try {
            setActive(await api(`/api/commerce/tickets/${id}`));
            await load();
        }
        catch (e: any) { setError(e.message); }
    }

    async function sendReply() {
        if (!active || !reply.trim()) return;
        setBusy(true); setError(""); setMsg("");
        try {
            const d = await api(`/api/commerce/tickets/${active.id}/reply`, {
                method: "POST",
                body: JSON.stringify({ body: reply.trim() }),
            });
            setActive(d);
            setReply("");
            setMsg(tr("Reply sent."));
            await load();
        }
        catch (e: any) { setError(e.message); }
        setBusy(false);
    }

    async function patch(payload: Record<string, any>, note?: string) {
        if (!active) return;
        setBusy(true); setError(""); setMsg("");
        try {
            const d = await api(`/api/commerce/tickets/${active.id}`, {
                method: "PATCH",
                body: JSON.stringify(payload),
            });
            setActive(d);
            if (note) setMsg(note);
            await load();
        }
        catch (e: any) { setError(e.message); }
        setBusy(false);
    }

    return (<div>
      <ShopHeader title={tr("Support inbox")} sub={tr("Reply to customer tickets and manage their status.")}
        action={<div className="flex gap-2"><span className="ry-badge">{openCount} {tr("open")}</span><span className="ry-badge">{unreadCount} {tr("unread")}</span></div>}/>
      {error && <ErrorNote error={error}/>}
      {msg && <OkNote msg={msg}/>}

      <div className="grid lg:grid-cols-[340px_1fr] gap-4 mt-4">
        <div className="rm-admin-card p-3">
          <div className="flex flex-wrap gap-1 mb-2">
            {STATUS_TABS.map((s) => (<button key={s} onClick={() => setStatus(s)} className={`ry-tab text-xs ${status === s ? "font-bold" : ""}`} aria-pressed={status === s}>{tr(s === "any" ? "All" : s)}</button>))}
          </div>
          <div className="flex gap-1 mb-2">
            <input className="rm-input text-xs" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr("Search subject…")} onKeyDown={(e) => { if (e.key === "Enter") load(); }}/>
            <button className="rm-btn rm-btn-ghost text-xs" onClick={load}>{tr("Search")}</button>
          </div>
          {items === null ? <Spinner /> : items.length === 0 ? <EmptyState>{tr("No tickets in this view.")}</EmptyState> : (<div className="divide-y divide-rm-border max-h-[70vh] overflow-y-auto">
              {items.map((t) => (<button key={t.id} onClick={() => openTicket(t.id)} className={`w-full text-start p-2 hover:bg-rm-gray rounded ${active?.id === t.id ? "bg-rm-gray" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-rm-dark truncate">{t.subject}</span>
                    {t.priority === "high" && <span className="text-[10px] text-rm-red font-bold uppercase">{tr("high")}</span>}
                    {t.unread > 0 && <span className="text-[10px] text-rm-blue font-bold">{t.unread} {tr("unread")}</span>}
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <span className="text-xs text-rm-muted truncate">{t.customer_name || t.customer_email}</span>
                    <StatusBadge status={t.status}/>
                  </div>
                  <div className="text-[11px] text-rm-muted mt-1">{fmtDateTime(t.last_reply_at || t.updated_at, locale)} · {t.message_count} {tr("messages")}</div>
                </button>))}
            </div>)}
        </div>

        <div className="rm-admin-card p-4">
          {!active ? (<EmptyState>{tr("Select a ticket to view the conversation.")}</EmptyState>) : (<div className="space-y-3">
              <div className="flex items-center justify-between gap-2 border-b border-rm-border pb-2">
                <div>
                  <h3 className="font-bold text-rm-dark">{active.subject}</h3>
                  <p className="text-xs text-rm-muted">{active.customer_name} · {active.customer_email} {active.order_id ? `· ${tr("Order")} #${active.order_id}` : ""}</p>
                </div>
                <div className="flex items-center gap-1">
                  <select className="rm-input text-xs" value={active.status} onChange={(e) => patch({ status: e.target.value }, tr("Status updated."))} disabled={busy}>
                    {["open", "pending", "resolved", "closed"].map((s) => <option key={s} value={s}>{tr(s)}</option>)}
                  </select>
                  <select className="rm-input text-xs" aria-label={tr("Assignee")} value={active.assigned_to} onChange={(e) => patch({ assigned_to: Number(e.target.value) }, tr("Assignment updated."))} disabled={busy}>
                    <option value={0}>{tr("Unassigned")}</option>
                    {staff.map((s) => <option key={s.id} value={s.id}>{s.display_name || s.username}</option>)}
                  </select>
                  <select className="rm-input text-xs" value={active.priority} onChange={(e) => patch({ priority: e.target.value }, tr("Priority updated."))} disabled={busy}>
                    {["low", "normal", "high"].map((p) => <option key={p} value={p}>{tr(p)}</option>)}
                  </select>
                </div>
              </div>

              <div className="space-y-2 max-h-[45vh] overflow-y-auto pe-1">
                {active.messages?.map((m: any) => (<div key={m.id} className={`p-3 rounded-md text-sm ${m.author_role === "support" ? "bg-rm-blue/5 border border-rm-blue/20 ms-8" : "bg-rm-gray me-8"}`}>
                    <div className="text-[11px] text-rm-muted mb-1">{m.author_role === "support" ? tr("Support") : m.author_name || tr("Customer")} · {fmtDateTime(m.created_at, locale)}</div>
                    <div className="whitespace-pre-wrap text-rm-dark">{m.body}</div>
                  </div>))}
              </div>

              {active.status !== "closed" ? (<div className="border-t border-rm-border pt-3">
                  <textarea className="rm-input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={tr("Write a reply…")}/>
                  <div className="flex gap-2 mt-2">
                    <button className="rm-btn rm-btn-primary" onClick={sendReply} disabled={busy || !reply.trim()}>{busy ? tr("Sending…") : tr("Send reply")}</button>
                    <button className="rm-btn rm-btn-ghost" onClick={() => patch({ status: "closed" }, tr("Ticket closed."))} disabled={busy}>{tr("Close ticket")}</button>
                  </div>
                </div>) : (<p className="text-xs text-rm-muted border-t border-rm-border pt-3">{tr("This ticket is closed.")}</p>)}
            </div>)}
        </div>
      </div>
    </div>);
}
