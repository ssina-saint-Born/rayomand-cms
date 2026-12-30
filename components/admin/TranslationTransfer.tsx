"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useRef, useState } from "react";
import { api, apiFetch } from "@/lib/client";
import { PageHeader, Notice } from "./ui";

interface Lang { id: number; name: string; slug: string; locale: string }

// Export translations to XLIFF/PO and import a translated file back.
export default function TranslationTransfer() {
    const { t: tr } = useI18n();
    const [langs, setLangs] = useState<Lang[]>([]);
    const [defLang, setDefLang] = useState("");
    const [target, setTarget] = useState("");
    const [format, setFormat] = useState("xliff21");
    const [strings, setStrings] = useState(false);
    const [terms, setTerms] = useState(true);
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [preview, setPreview] = useState<any>(null);
    const [busy, setBusy] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        (async () => {
            try {
                const [list, settings] = await Promise.all([
                    api<Lang[]>("/api/content/languages"),
                    api<Record<string, any>>("/api/content/settings"),
                ]);
                setLangs(list);
                setDefLang(settings.default_language || list[0]?.slug || "");
                const other = list.find((l) => l.slug !== settings.default_language) || list[1];
                if (other) setTarget(other.slug);
            }
            catch (e: any) {
                setError(e.message);
            }
        })();
    }, []);

    function exportUrl(): string {
        const q = new URLSearchParams({ lang: target, format });
        if (defLang) q.set("source", defLang);
        if (strings) q.set("strings", "1");
        if (!terms) q.set("terms", "0");
        return `/api/content/translations/export?${q.toString()}`;
    }

    async function doImport(apply: boolean) {
        const file = fileRef.current?.files?.[0];
        if (!file) { setError(tr("Choose a file to import.")); return; }
        setBusy(true);
        setError("");
        setMsg("");
        try {
            const form = new FormData();
            form.append("file", file);
            if (target) form.append("lang", target);
            if (apply) form.append("apply", "1");
            const res = await apiFetch("/api/content/translations/import", { method: "POST", body: form });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message_key || data.error || "Import failed");
            setPreview(data);
            if (apply) setMsg(tr("Import applied: {0} entries written.", { "0": String(data.result?.applied ?? 0) }));
        }
        catch (e: any) {
            setError(e.message);
        }
        finally {
            setBusy(false);
        }
    }

    return (<div>
      <PageHeader title={tr("Import & export translations")}/>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rm-admin-card p-4 space-y-3">
          <h3 className="font-semibold text-sm">{tr("Export")}</h3>
          <p className="text-xs text-rm-muted">{tr("Download the source strings and any existing translations for one language, to translate offline.")}</p>
          <label className="block text-xs text-rm-muted">{tr("Target language")}
            <select className="rm-input mt-1" value={target} onChange={(e) => setTarget(e.target.value)}>
              {langs.filter((l) => l.slug !== defLang).map((l) => <option key={l.slug} value={l.slug}>{l.name}</option>)}
            </select>
          </label>
          <label className="block text-xs text-rm-muted">{tr("Format")}
            <select className="rm-input mt-1" value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="xliff21">XLIFF 2.1</option>
              <option value="xliff12">XLIFF 1.2</option>
              <option value="po">PO (Gettext)</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-rm-muted"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)}/> {tr("Include categories and tags")}</label>
          <label className="flex items-center gap-2 text-xs text-rm-muted"><input type="checkbox" checked={strings} onChange={(e) => setStrings(e.target.checked)}/> {tr("Include interface strings")}</label>
          <a className="rm-btn rm-btn-primary inline-block" href={exportUrl()} download>{tr("Download file")}</a>
        </div>

        <div className="rm-admin-card p-4 space-y-3">
          <h3 className="font-semibold text-sm">{tr("Import")}</h3>
          <p className="text-xs text-rm-muted">{tr("Upload a translated XLIFF or PO file. Preview first, then apply.")}</p>
          <input ref={fileRef} type="file" accept=".xlf,.xliff,.po,.pot" className="text-xs"/>
          <div className="flex gap-2">
            <button className="rm-btn rm-btn-secondary" disabled={busy} onClick={() => doImport(false)}>{tr("Preview")}</button>
            <button className="rm-btn rm-btn-primary" disabled={busy} onClick={() => doImport(true)}>{tr("Apply import")}</button>
          </div>
          {preview && (<div className="text-xs space-y-1 border-t border-rm-border pt-2 mt-2">
              <p>{tr("Format:")} <b>{preview.format}</b> · {tr("Entries:")} <b>{preview.count}</b> · {preview.sourceLang} → {preview.targetLang}</p>
              <div className="max-h-64 overflow-auto rm-admin-card p-2">
                <table className="rm-table text-[11px]">
                  <thead><tr><th>{tr("Reference")}</th><th>{tr("Source")}</th><th>{tr("Translation")}</th></tr></thead>
                  <tbody>
                    {preview.sample?.map((e: any, i: number) => (<tr key={i}><td className="text-rm-muted">{e.ref}</td><td className="truncate max-w-[160px]">{e.source}</td><td className="truncate max-w-[160px]">{e.target}</td></tr>))}
                  </tbody>
                </table>
              </div>
            </div>)}
        </div>
      </div>
    </div>);
}
