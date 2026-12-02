"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";

export default function AccountCoupons() {
    const { t: tr } = useI18n();
    const [items, setItems] = useState<any[] | null>(null);
    const [error, setError] = useState("");
    const [copied, setCopied] = useState("");

    useEffect(() => {
        (async () => {
            try {
                const d = await api<{ coupons: any[] }>("/api/storefront/coupons");
                setItems(d.coupons);
            }
            catch (e: any) { setError(e.message); setItems([]); }
        })();
    }, []);

    async function copy(code: string) {
        try { await navigator.clipboard.writeText(code); setCopied(code); setTimeout(() => setCopied(""), 1500); }
        catch { /* clipboard blocked */ }
    }

    function describe(c: any): string {
        if (c.discount_type === "percent") return `${c.amount}% ${tr("off")}`;
        if (c.discount_type === "fixed_cart") return `${c.amount} ${tr("off your order")}`;
        return `${c.amount} ${tr("off per item")}`;
    }

    if (items === null) return <div className="shop-card h-24 animate-pulse bg-shop-border/40"/>;
    return (<div className="space-y-4">
      <h2 className="font-extrabold text-lg">{tr("Available coupons")}</h2>
      {error && <p className="text-sm text-shop-red font-semibold">{tr(error)}</p>}
      {items.length === 0 ? <div className="shop-card p-8 text-center text-shop-muted text-sm">{tr("There are no active coupons right now.")}</div> : (<div className="grid sm:grid-cols-2 gap-4">
          {items.map((c) => (<div key={c.code} className="shop-card p-5 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-shop-purple text-lg">{c.code}</span>
                <button className="text-xs font-semibold text-shop-purple hover:underline" onClick={() => copy(c.code)}>{copied === c.code ? tr("Copied!") : tr("Copy")}</button>
              </div>
              <p className="text-sm font-semibold">{describe(c)}</p>
              {c.description && <p className="text-xs text-shop-muted">{c.description}</p>}
              {c.minimum_amount > 0 && <p className="text-xs text-shop-muted">{tr("Minimum order")}: {c.minimum_amount}</p>}
              {c.expiry_date && <p className="text-xs text-shop-muted">{tr("Expires")}: {new Date(c.expiry_date).toLocaleDateString()}</p>}
            </div>))}
        </div>)}
    </div>);
}
