"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";

export default function AccountTickets({ initialTicketId }: { initialTicketId?: number }) {
    const { t: tr, locale } = useI18n();
    const [items, setItems] = useState<any[] | null>(null);
    const [unreadCount, setUnreadCount] = useState(0);
    const [active, setActive] = useState<any | null>(null);
    const [form, setForm] = useState({ subject: "", body: "", order_id: "" });
    const [showForm, setShowForm] = useState(false);
    const [reply, setReply] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    async function load() {
        try {
            const d = await api<{ items: any[]; unread_count: number }>("/api/storefront/tickets?per_page=50");
            setItems(d.items);
            setUnreadCount(d.unread_count);
        }
        catch (e: any) { setError(e.message); setItems([]); }
    }
    useEffect(() => {
        load();
        if (initialTicketId) openTicket(initialTicketId);
    }, [initialTicketId]);

    async function openTicket(id: number) {
        setError("");
        try { setActive(await api(`/api/storefront/tickets/${id}`)); await load(); }
        catch (e: any) { setError(e.message); }
    }
    async function createTicket(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true); setError("");
        try {
            const d = await api("/api/storefront/tickets", {
                method: "POST",
                body: JSON.stringify({ subject: form.subject, body: form.body, order_id: form.order_id.trim() }),
            });
            setForm({ subject: "", body: "", order_id: "" });
            setShowForm(false);
            setActive(d);
            await load();
        }
        catch (e: any) { setError(e.message); }
        setBusy(false);
    }
    async function sendReply() {
        if (!active || !reply.trim()) return;
        setBusy(true); setError("");
        try {
            setActive(await api(`/api/storefront/tickets/${active.id}/reply`, { method: "POST", body: JSON.stringify({ body: reply.trim() }) }));
            setReply("");
            await load();
        }
        catch (e: any) { setError(e.message); }
        setBusy(false);
    }
    async function closeTicket() {
        if (!active) return;
        setBusy(true); setError("");
        try {
            setActive(await api(`/api/storefront/tickets/${active.id}/close`, { method: "POST" }));
            await load();
        }
        catch (e: any) { setError(e.message); }
        setBusy(false);
    }

    if (active) {
        return (<div className="shop-card p-5 space-y-3">
          <button className="text-sm text-shop-purple font-semibold hover:underline" onClick={() => setActive(null)}>← {tr("Back to tickets")}</button>
          <div className="flex items-center justify-between">
            <h2 className="font-extrabold text-lg">{active.subject}</h2>
            <span className="shop-badge bg-shop-purple/10 text-shop-purple capitalize">{tr(active.status)}</span>
          </div>
          {error && <p className="text-sm text-shop-red font-semibold">{tr(error)}</p>}
          <div className="space-y-2">
            {active.messages?.map((m: any) => (<div key={m.id} className={`p-3 rounded-md text-sm ${m.author_role === "support" ? "bg-shop-purple/5" : "bg-shop-border/30"}`}>
                <div className="text-[11px] text-shop-muted mb-1">{m.author_role === "support" ? tr("Support") : tr("You")} · {new Date(m.created_at).toLocaleString(locale === "fa" ? "fa-IR" : "en-US")}</div>
                <div className="whitespace-pre-wrap">{m.body}</div>
              </div>))}
          </div>
          {active.status !== "closed" ? (<div className="border-t border-shop-border pt-3 space-y-2">
              <textarea className="shop-input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={tr("Write a reply…")}/>
              <div className="flex gap-2">
                <button className="shop-btn shop-btn-primary" onClick={sendReply} disabled={busy || !reply.trim()}>{tr("Send reply")}</button>
                <button className="shop-btn" onClick={closeTicket} disabled={busy}>{tr("Close ticket")}</button>
              </div>
            </div>) : <p className="text-xs text-shop-muted border-t border-shop-border pt-3">{tr("This ticket is closed.")}</p>}
        </div>);
    }

    return (<div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-extrabold text-lg">{tr("Support tickets")}</h2>
        {unreadCount > 0 && <span className="shop-badge bg-shop-purple/10 text-shop-purple">{unreadCount} {tr("unread messages")}</span>}
        <button className="shop-btn shop-btn-primary" onClick={() => setShowForm(!showForm)}>{showForm ? tr("Cancel") : tr("New ticket")}</button>
      </div>
      {error && <p className="text-sm text-shop-red font-semibold">{tr(error)}</p>}
      {showForm && (<form onSubmit={createTicket} className="shop-card p-5 space-y-3">
          <input className="shop-input" placeholder={tr("Subject")} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} required minLength={3} maxLength={200}/>
          <input className="shop-input" placeholder={tr("Order number (optional)")} value={form.order_id} onChange={(e) => setForm({ ...form, order_id: e.target.value })}/>
          <textarea className="shop-input" rows={4} placeholder={tr("Describe your issue…")} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} required minLength={5}/>
          <button className="shop-btn shop-btn-primary" disabled={busy}>{busy ? tr("Sending…") : tr("Submit ticket")}</button>
        </form>)}
      {items === null ? <div className="shop-card h-24 animate-pulse bg-shop-border/40"/> : items.length === 0 ? <div className="shop-card p-8 text-center text-shop-muted text-sm">{tr("You have not opened any tickets yet.")}</div> : (<div className="shop-card divide-y divide-shop-border">
          {items.map((t) => (<button key={t.id} onClick={() => openTicket(t.id)} className="w-full text-start p-4 hover:bg-shop-border/20 flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold">{t.subject}</div>
                <div className="text-xs text-shop-muted">{new Date(t.updated_at).toLocaleDateString(locale === "fa" ? "fa-IR" : "en-US")} · {t.message_count} {tr("messages")}</div>
              </div>
              <div className="flex items-center gap-2">
                {t.unread > 0 && <span className="shop-badge bg-shop-purple text-white">{t.unread} {tr("unread")}</span>}
                <span className="shop-badge bg-shop-purple/10 text-shop-purple capitalize">{tr(t.status)}</span>
              </div>
            </button>))}
        </div>)}
    </div>);
}
