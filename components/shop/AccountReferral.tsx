"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";

export default function AccountReferral() {
    const { t: tr } = useI18n();
    const [data, setData] = useState<any | null>(null);
    const [error, setError] = useState("");
    const [copied, setCopied] = useState("");

    useEffect(() => {
        (async () => {
            try { setData(await api("/api/storefront/referral")); }
            catch (e: any) { setError(e.message); }
        })();
    }, []);

    async function copy(value: string, which: string) {
        try { await navigator.clipboard.writeText(value); setCopied(which); setTimeout(() => setCopied(""), 1500); }
        catch { /* clipboard blocked */ }
    }

    if (error) return <p className="text-sm text-shop-red font-semibold">{tr(error)}</p>;
    if (!data) return <div className="shop-card h-24 animate-pulse bg-shop-border/40"/>;
    return (<div className="shop-card p-6 max-w-xl space-y-4">
      <h2 className="font-extrabold text-lg">{tr("Refer a friend")}</h2>
      <p className="text-sm text-shop-muted">{tr("Share your code. When someone signs up with it, they are linked to you.")}</p>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 border border-shop-border rounded-lg px-4 py-3">
          <div>
            <p className="text-xs text-shop-muted">{tr("Your code")}</p>
            <p className="font-mono font-bold text-lg text-shop-purple">{data.code}</p>
          </div>
          <button className="text-sm font-semibold text-shop-purple hover:underline" onClick={() => copy(data.code, "code")}>{copied === "code" ? tr("Copied!") : tr("Copy")}</button>
        </div>
        <div className="flex items-center justify-between gap-2 border border-shop-border rounded-lg px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs text-shop-muted">{tr("Share link")}</p>
            <p className="text-sm truncate">{data.url}</p>
          </div>
          <button className="text-sm font-semibold text-shop-purple hover:underline shrink-0" onClick={() => copy(data.url, "url")}>{copied === "url" ? tr("Copied!") : tr("Copy")}</button>
        </div>
      </div>
      <p className="text-sm">{tr("Signups attributed")}: <strong className="text-shop-purple text-lg">{data.attributed_signups}</strong></p>
    </div>);
}
