"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/client";

export default function AccountNotifications() {
    const { t: tr, locale } = useI18n();
    const [items, setItems] = useState<any[] | null>(null);
    const [unread, setUnread] = useState(0);
    const [error, setError] = useState("");

    async function load() {
        try {
            const d = await api<any>("/api/storefront/notifications?limit=100");
            setItems(d.notifications || []);
            setUnread(d.unread || 0);
        } catch (e: any) { setError(e.message); }
    }
    useEffect(() => { load(); }, []);

    async function mark(id?: number) {
        try {
            const d = await api<any>("/api/storefront/notifications", {
                method: "POST",
                body: JSON.stringify(id ? { ids: [id] } : {}),
            });
            setUnread(d.unread || 0);
            setItems((list) => (list || []).map((n) => id && n.id !== id ? n : { ...n, read_at: new Date().toISOString() }));
        } catch (e: any) { setError(e.message); }
    }

    return (<div className="shop-card p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-extrabold text-lg">{tr("Notifications")}</h2>
        {unread > 0 && <button className="text-sm font-semibold text-shop-purple hover:underline" onClick={() => mark()}>{tr("Mark all read")}</button>}
      </div>
      {error && <p className="text-sm text-shop-red">{tr(error)}</p>}
      {items === null ? <p className="text-sm text-shop-muted">{tr("Loading…")}</p> : items.length === 0
        ? <p className="text-sm text-shop-muted">{tr("No notifications yet.")}</p>
        : (<div className="divide-y divide-shop-border">
          {items.map((n: any) => (<div key={n.id} className="py-3 flex gap-3 items-start">
              <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${n.read_at ? "bg-shop-border" : "bg-shop-purple"}`}/>
              <div className="flex-1 min-w-0">
                {n.url ? <Link href={n.url} className="font-bold hover:text-shop-purple block">{tr(n.title)}</Link> : <p className="font-bold">{tr(n.title)}</p>}
                {n.body && <p className="text-sm text-shop-muted mt-1">{tr(n.body)}</p>}
                <p className="text-xs text-shop-muted mt-1">{new Date(n.created_at).toLocaleString(locale === "fa" ? "fa-IR" : "en-US")}</p>
              </div>
              {!n.read_at && <button className="text-xs text-shop-purple font-semibold" onClick={() => mark(n.id)}>{tr("Mark read")}</button>}
            </div>))}
        </div>)}
    </div>);
}
