"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Spinner, EmptyState } from "@/components/admin/ui";
import { ShopHeader, ErrorNote, fmtDateTime, Pager } from "@/components/shop/admin/shared";

export default function ContactInbox() {
    const { t: tr, locale } = useI18n();
    const [data, setData] = useState<any>(null);
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState("unhandled");
    const [error, setError] = useState("");

    async function load() {
        setError("");
        try {
            setData(await api<any>(`/api/commerce/contact-messages?status=${status}&page=${page}`));
        } catch (e: any) { setError(e.message); }
    }
    useEffect(() => { load(); }, [status, page]);

    async function handle(id: number, handled: boolean) {
        try {
            await api("/api/commerce/contact-messages", { method: "PATCH", body: JSON.stringify({ id, handled }) });
            load();
        } catch (e: any) { setError(e.message); }
    }
    async function remove(id: number) {
        if (!confirm(tr("Delete this message?"))) return;
        try {
            await api(`/api/commerce/contact-messages?id=${id}`, { method: "DELETE" });
            load();
        } catch (e: any) { setError(e.message); }
    }

    return (<div>
      <ShopHeader
        title={tr("Contact messages")}
        sub={tr("Messages submitted through the public contact form.")}
        action={<div className="flex gap-2">
          <select className="rm-input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="unhandled">{tr("Unhandled")}</option>
            <option value="handled">{tr("Handled")}</option>
            <option value="any">{tr("All")}</option>
          </select>
          <button className="rm-btn rm-btn-secondary" onClick={load}>{tr("Refresh")}</button>
        </div>}/>

      <ErrorNote error={error}/>
      {!data ? <Spinner label={tr("Loading messages…")}/> : !data.items.length
        ? <EmptyState><div><strong>{tr("No messages here.")}</strong><p className="text-sm text-rm-muted mt-1">{tr("New public contact submissions will appear in this inbox.")}</p></div></EmptyState>
        : (<div className="space-y-3">
          {data.items.map((m: any) => (<article key={m.id} className="rm-admin-card p-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-rm-surface-2 flex items-center justify-center text-sm font-bold text-rm-muted flex-shrink-0">{m.name.slice(0, 1).toUpperCase()}</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="font-semibold text-sm text-rm-dark">{m.subject}</h2>
                    <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${m.handled ? "bg-green-50 text-rm-green" : "bg-yellow-50 text-rm-yellow"}`}>{m.handled ? tr("Handled") : tr("Unhandled")}</span>
                  </div>
                  <p className="text-xs text-rm-muted mt-0.5">{m.name} · <a className="hover:underline" href={`mailto:${m.email}`}>{m.email}</a> · {fmtDateTime(m.created_at, locale)}</p>
                  <p className="text-sm text-rm-dark whitespace-pre-wrap mt-3">{m.message}</p>
                </div>
                <div className="flex flex-col gap-1 flex-shrink-0">
                  <button className="text-xs text-rm-blue font-semibold" onClick={() => handle(m.id, !m.handled)}>{m.handled ? tr("Reopen") : tr("Mark handled")}</button>
                  <button className="text-xs text-rm-muted hover:text-rm-red" onClick={() => remove(m.id)}>{tr("Delete")}</button>
                </div>
              </div>
            </article>))}
          <Pager page={data.page} pages={data.pages} onPage={setPage}/>
        </div>)}
    </div>);
}
