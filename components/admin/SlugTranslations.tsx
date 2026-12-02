"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { PageHeader, Spinner, Notice } from "./ui";

interface Kind { kind: string; label: string; source: string }
interface Lang { id: number; name: string; slug: string }

// Translated URL slugs and per-language locale fallbacks on one screen,
// because both are per-language structural settings.
export default function SlugTranslations() {
    const { t: tr } = useI18n();
    const [kinds, setKinds] = useState<Kind[]>([]);
    const [langs, setLangs] = useState<Lang[]>([]);
    const [langId, setLangId] = useState(0);
    const [values, setValues] = useState<Record<string, string>>({});
    const [fallbacks, setFallbacks] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");

    async function load(id: number) {
        setLoading(true);
        try {
            const data = await api<{ kinds: Kind[]; languages: Lang[]; translations: Array<{ language_id: number; kind: string; source: string; translation: string }> }>(`/api/content/slug-translations?lang=${id}`);
            setKinds(data.kinds);
            setLangs(data.languages);
            const map: Record<string, string> = {};
            for (const t of data.translations) map[`${t.kind}:${t.source}`] = t.translation;
            setValues(map);
            const fb = await api<{ fallbacks: string[] }>(`/api/content/languages/${id}/fallbacks`);
            setFallbacks(fb.fallbacks || []);
        }
        catch (e: any) {
            setError(e.message);
        }
        setLoading(false);
    }

    useEffect(() => {
        (async () => {
            try {
                const first = await api<{ kinds: Kind[]; languages: Lang[] }>("/api/content/slug-translations");
                setKinds(first.kinds || []);
                setLangs(first.languages || []);
                const id = first.languages?.[0]?.id || 0;
                setLangId(id);
                if (id) await load(id);
            }
            catch (e: any) {
                setError(e.message);
                setLoading(false);
            }
        })();
    }, []);

    async function changeLang(id: number) {
        setLangId(id);
        await load(id);
    }

    async function saveSlug(kind: string, source: string, translation: string) {
        try {
            await api("/api/content/slug-translations", { method: "POST", body: JSON.stringify({ language_id: langId, kind, source, translation }) });
            setValues((p) => ({ ...p, [`${kind}:${source}`]: translation }));
            setMsg(tr("Saved."));
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    async function saveFallbacks(next: string[]) {
        try {
            const r = await api<{ fallbacks: string[] }>(`/api/content/languages/${langId}/fallbacks`, { method: "PATCH", body: JSON.stringify({ fallbacks: next }) });
            setFallbacks(r.fallbacks);
            setMsg(tr("Fallbacks saved."));
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    const current = langs.find((l) => l.id === langId);

    return (<div>
      <PageHeader title={tr("URL slugs & fallbacks")}/>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <label className="block text-xs text-rm-muted mb-4 max-w-xs">{tr("Language")}
        <select className="rm-input mt-1" value={langId} onChange={(e) => changeLang(Number(e.target.value))}>
          {langs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>

      {loading ? <Spinner /> : (<div className="grid gap-6 lg:grid-cols-2">
        <div className="rm-admin-card p-4">
          <h3 className="font-semibold text-sm mb-1">{tr("Translated URL slugs")}</h3>
          <p className="text-xs text-rm-muted mb-3">{tr("Translate the route segments used in this language's public URLs, e.g. topics → دسته.")}</p>
          <table className="rm-table">
            <thead><tr><th>{tr("Default segment")}</th><th>{tr("In {0}", { "0": current?.name || "" })}</th></tr></thead>
            <tbody>
              {kinds.map((k) => (<tr key={`${k.kind}:${k.source}`}>
                  <td className="text-xs"><div className="font-medium">/{k.source}</div><div className="text-rm-muted">{tr(k.label)}</div></td>
                  <td>
                    <input className="rm-input text-xs" value={values[`${k.kind}:${k.source}`] || ""} placeholder={k.source}
                      onChange={(e) => setValues((p) => ({ ...p, [`${k.kind}:${k.source}`]: e.target.value }))}
                      onBlur={(e) => saveSlug(k.kind, k.source, e.target.value)}/>
                  </td>
                </tr>))}
            </tbody>
          </table>
        </div>

        <div className="rm-admin-card p-4">
          <h3 className="font-semibold text-sm mb-1">{tr("Locale fallback")}</h3>
          <p className="text-xs text-rm-muted mb-3">{tr("When a translation is missing in this language, fall back to these languages in order.")}</p>
          <div className="space-y-2">
            {langs.filter((l) => l.id !== langId).map((l) => (<label key={l.id} className="flex items-center gap-2 text-xs text-rm-muted">
                <input type="checkbox" checked={fallbacks.includes(l.slug)} onChange={(e) => {
                    const next = e.target.checked ? [...fallbacks, l.slug] : fallbacks.filter((s) => s !== l.slug);
                    setFallbacks(next);
                    saveFallbacks(next);
                }}/> {l.name} ({l.slug})
              </label>))}
          </div>
        </div>
      </div>)}
    </div>);
}
