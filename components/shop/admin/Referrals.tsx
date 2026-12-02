"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Spinner, EmptyState } from "@/components/admin/ui";
import { ShopHeader, fmtDate, ErrorNote } from "./shared";

export default function Referrals() {
    const { t: tr, locale } = useI18n();
    const [data, setData] = useState<any | null>(null);
    const [error, setError] = useState("");

    useEffect(() => {
        (async () => {
            try { setData(await api("/api/commerce/referrals?per_page=50")); }
            catch (e: any) { setError(e.message); }
        })();
    }, []);

    return (<div>
      <ShopHeader title={tr("Referrals")} sub={tr("Who is referring customers, and how many signups each code drove.")}/>
      {error && <ErrorNote error={error}/>}
      {!data ? <Spinner /> : (<div className="grid lg:grid-cols-2 gap-4 mt-4">
          <div className="rm-admin-card p-4">
            <h3 className="font-semibold mb-3">{tr("Leaderboard")}</h3>
            {data.leaderboard.length === 0 ? <EmptyState>{tr("No referrals yet.")}</EmptyState> : (<table className="rm-table w-full text-sm">
                <thead><tr><th>{tr("User")}</th><th>{tr("Code")}</th><th>{tr("Signups")}</th><th>{tr("Joined")}</th></tr></thead>
                <tbody>
                  {data.leaderboard.map((b: any) => (<tr key={b.user_id}>
                      <td className="font-semibold">{b.name}</td>
                      <td className="font-mono text-xs">{b.code}</td>
                      <td>{b.signups}</td>
                      <td className="text-xs text-rm-muted">{fmtDate(b.joined, locale)}</td>
                    </tr>))}
                </tbody>
              </table>)}
          </div>
          <div className="rm-admin-card p-4">
            <h3 className="font-semibold mb-3">{tr("Recent attributions")}</h3>
            {data.items.length === 0 ? <EmptyState>{tr("No attributions recorded.")}</EmptyState> : (<table className="rm-table w-full text-sm">
                <thead><tr><th>{tr("Referrer")}</th><th>{tr("Code")}</th><th>{tr("Date")}</th></tr></thead>
                <tbody>
                  {data.items.map((r: any) => (<tr key={r.id}>
                      <td>{r.referrer_name || `#${r.referrer_user_id}`}</td>
                      <td className="font-mono text-xs">{r.code}</td>
                      <td className="text-xs text-rm-muted">{fmtDate(r.created_at, locale)}</td>
                    </tr>))}
                </tbody>
              </table>)}
          </div>
        </div>)}
    </div>);
}
