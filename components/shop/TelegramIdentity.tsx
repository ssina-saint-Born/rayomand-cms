"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";

declare global {
    interface Window {
        Telegram?: { WebApp?: { initData?: string } };
    }
}

export default function TelegramIdentity() {
    const { t: tr } = useI18n();
    const [identity, setIdentity] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");

    async function load() {
        try {
            const d = await api<any>("/api/access/account/telegram/link");
            setIdentity(d.linked);
        } catch (e: any) { setError(e.message); }
        finally { setLoading(false); }
    }
    useEffect(() => { load(); }, []);

    async function link() {
        const initData = window.Telegram?.WebApp?.initData;
        if (!initData) { setError(tr("Open this page inside your Telegram bot to link your account.")); return; }
        setBusy(true); setError(""); setMessage("");
        try {
            const d = await api<any>("/api/access/account/telegram/link", { method: "POST", body: JSON.stringify({ initData }) });
            setIdentity(d.linked);
            setMessage(tr("Telegram account linked."));
        } catch (e: any) { setError(e.message); }
        setBusy(false);
    }
    async function unlink() {
        setBusy(true); setError(""); setMessage("");
        try {
            await api("/api/access/account/telegram", { method: "DELETE" });
            setIdentity(null);
            setMessage(tr("Telegram account unlinked."));
        } catch (e: any) { setError(e.message); }
        setBusy(false);
    }

    return (<div className="pt-3 border-t border-shop-border space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-semibold">{tr("Telegram")}</p>
          <p className="text-xs text-shop-muted">{loading ? tr("Loading…") : identity ? `@${identity.username || identity.provider_id}` : tr("Not linked")}</p>
        </div>
        {identity
          ? <button type="button" className="shop-btn shop-btn-secondary" onClick={unlink} disabled={busy}>{busy ? tr("Please wait…") : tr("Unlink")}</button>
          : <button type="button" className="shop-btn shop-btn-secondary" onClick={link} disabled={busy || loading}>{busy ? tr("Linking…") : tr("Link Telegram")}</button>}
      </div>
      {message && <p className="text-sm font-semibold text-shop-green">{message}</p>}
      {error && <p className="text-sm font-semibold text-shop-red">{tr(error)}</p>}
    </div>);
}
