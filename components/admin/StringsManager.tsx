"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/client";
import { PageHeader, Spinner, Notice, EmptyState } from "./ui";

interface Language {
    id: number;
    name: string;
    slug: string;
}

interface StrRow {
    id?: number;
    source: string;
    translation: string;
}

// String translations: the site's own interface strings can be translated per
// language without editing code.
export default function StringsManager() {
    const { t: tr } = useI18n();
    const [langs, setLangs] = useState<Language[]>([]);
    const [active, setActive] = useState<number | null>(null);
    const [rows, setRows] = useState<StrRow[]>([]);
    const [dirty, setDirty] = useState<Record<string, string>>({});
    const [loading, setLoading] = useState(true);
    const [msg, setMsg] = useState("");
    const [error, setError] = useState("");
    const [aiBusy, setAiBusy] = useState(false);

    useEffect(() => {
        (async () => {
            try {
                const all = await api<Language[]>("/api/content/languages");
                setLangs(all);
                if (all[0]) setActive(all[0].id);
            }
            catch (e: any) {
                setError(e.message);
            }
            setLoading(false);
        })();
    }, []);

    useEffect(() => {
        if (!active) return;
        (async () => {
            try {
                const existing = await api<StrRow[]>(`/api/content/language-strings?language_id=${active}`);
                setRows(existing);
                setDirty({});
            }
            catch (e: any) {
                setError(e.message);
            }
        })();
    }, [active]);

    const current = useMemo(() => langs.find((l) => l.id === active) || null, [langs, active]);

    async function addSource(e: React.FormEvent<HTMLFormElement>) {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const source = String(fd.get("source") || "").trim();
        if (!source) return;
        setRows((prev) => [...prev, { source, translation: "" }]);
        setDirty((p) => ({ ...p, [source]: "" }));
        e.currentTarget.reset();
    }

    async function saveAll() {
        if (!active) return;
        setMsg("");
        setError("");
        try {
            for (const [source, translation] of Object.entries(dirty)) {
                await api("/api/content/language-strings", {
                    method: "POST",
                    body: JSON.stringify({ language_id: active, source, translation }),
                });
            }
            setMsg(tr("Translations saved."));
            setDirty({});
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    async function autoTranslate() {
        if (!active) return;
        setMsg("");
        setError("");
        setAiBusy(true);
        try {
            const r = await api<{ translated: number }>("/api/content/machine-translate", {
                method: "POST",
                body: JSON.stringify({ action: "strings", language_id: active }),
            });
            setMsg(tr("{0} string(s) translated. Reloading…", { "0": String(r.translated) }));
            const existing = await api<StrRow[]>(`/api/content/language-strings?language_id=${active}`);
            setRows(existing);
            setDirty({});
        }
        catch (e: any) {
            setError(e.message);
        }
        finally {
            setAiBusy(false);
        }
    }

    if (loading) return <Spinner />;

    return (<div>
      <PageHeader title={tr("Strings translations")}/>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}
      {langs.length === 0 ? <EmptyState>{tr("Add a language first.")}</EmptyState> : (<div className="space-y-4">
          <div className="ry-tab-strip">
            {langs.map((l) => (<button key={l.id} className="ry-tab" aria-pressed={active === l.id} onClick={() => setActive(l.id)}>{l.name}</button>))}
          </div>
          <form onSubmit={addSource} className="flex gap-2 items-end">
            <label className="flex-1 text-xs text-rm-muted">{tr("Add a source string")}
              <input name="source" className="rm-input mt-1" placeholder={tr("e.g. Read more")}/>
            </label>
            <button className="rm-btn rm-btn-secondary" type="submit">{tr("Add")}</button>
          </form>
          <div className="rm-admin-card overflow-x-auto">
            {rows.length === 0 ? <EmptyState>{tr("No strings to translate yet.")}</EmptyState> : (<table className="rm-table">
                <thead><tr><th>{tr("Source")}</th><th>{tr("Translation")}{current ? ` — ${current.name}` : ""}</th></tr></thead>
                <tbody>
                  {rows.map((r) => (<tr key={r.source}>
                      <td className="text-sm">{r.source}</td>
                      <td>
                        <input
                          className="rm-input"
                          defaultValue={r.translation}
                          onChange={(e) => setDirty((p) => ({ ...p, [r.source]: e.target.value }))}
                        />
                      </td>
                    </tr>))}
                </tbody>
              </table>)}
          </div>
          <div className="flex gap-2">
            <button className="rm-btn rm-btn-primary" onClick={saveAll} disabled={!Object.keys(dirty).length}>{tr("Save translations")}</button>
            <button className="rm-btn rm-btn-secondary" onClick={autoTranslate} disabled={aiBusy || !current || current.slug === langs[0]?.slug}>{aiBusy ? tr("Translating…") : tr("Auto-translate missing strings")}</button>
          </div>
        </div>)}
    </div>);
}
