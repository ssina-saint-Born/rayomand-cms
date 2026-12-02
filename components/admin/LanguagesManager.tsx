"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { PageHeader, Spinner, Notice, EmptyState } from "./ui";

interface Language {
    id: number;
    name: string;
    slug: string;
    locale: string;
    is_rtl: number;
    flag_code: string;
    position: number;
    active: number;
}

const EMPTY = { name: "", slug: "", locale: "", is_rtl: false, flag_code: "" };

// Languages manager: add/edit/remove content languages, choose the default,
// and order them.
export default function LanguagesManager() {
    const { t: tr } = useI18n();
    const [items, setItems] = useState<Language[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [form, setForm] = useState<typeof EMPTY>(EMPTY);
    const [editing, setEditing] = useState<Language | null>(null);
    const [settings, setSettings] = useState<Record<string, any>>({});

    async function load() {
        setLoading(true);
        try {
            const [langs, s] = await Promise.all([
                api<Language[]>("/api/content/languages"),
                api<Record<string, any>>("/api/content/settings"),
            ]);
            setItems(langs);
            setSettings(s);
        }
        catch (e: any) {
            setError(e.message);
        }
        setLoading(false);
    }
    useEffect(() => { load(); }, []);

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setError("");
        try {
            if (editing) {
                await api(`/api/content/languages/${editing.id}`, { method: "PATCH", body: JSON.stringify(form) });
            }
            else {
                await api("/api/content/languages", { method: "POST", body: JSON.stringify(form) });
            }
            setForm(EMPTY);
            setEditing(null);
            await load();
        }
        catch (e: any) {
            setError(e.message);
        }
    }
    async function remove(id: number) {
        if (!confirm(tr("Delete this language? Its content moves to the default language.")))
            return;
        try {
            await api(`/api/content/languages/${id}`, { method: "DELETE" });
            await load();
        }
        catch (e: any) {
            setError(e.message);
        }
    }
    function startEdit(l: Language) {
        setEditing(l);
        setForm({ name: l.name, slug: l.slug, locale: l.locale, is_rtl: Number(l.is_rtl) === 1, flag_code: l.flag_code });
    }
    async function setDefault(slug: string) {
        setSettings((p) => ({ ...p, default_language: slug }));
        try {
            await api("/api/content/settings", { method: "POST", body: JSON.stringify({ default_language: slug }) });
            setMsg(tr("Default language updated."));
        }
        catch (e: any) {
            setError(e.message);
        }
    }
    async function saveUrlSettings(patch: Record<string, any>) {
        const next = { ...settings, ...patch };
        setSettings(next);
        try {
            await api("/api/content/settings", { method: "POST", body: JSON.stringify(patch) });
            setMsg(tr("Settings saved."));
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    return (<div>
      <PageHeader title={tr("Languages")}/>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <div className="flex flex-col lg:flex-row gap-6 items-start">
        <div className="w-full lg:w-80 shrink-0 rm-admin-card p-4">
          <h3 className="font-semibold text-sm mb-3">{editing ? tr("Edit language") : tr("Add language")}</h3>
          <form onSubmit={submit} className="space-y-3">
            <label className="block text-xs text-rm-muted">{tr("Name")}
              <input className="rm-input mt-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="فارسی" required/>
            </label>
            <label className="block text-xs text-rm-muted">{tr("Code")}
              <input className="rm-input mt-1" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="fa" required maxLength={3}/>
            </label>
            <label className="block text-xs text-rm-muted">{tr("Locale")}
              <input className="rm-input mt-1" value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value })} placeholder="fa_IR"/>
            </label>
            <label className="block text-xs text-rm-muted">{tr("Flag code")}
              <input className="rm-input mt-1" value={form.flag_code} onChange={(e) => setForm({ ...form, flag_code: e.target.value })} placeholder="ir" maxLength={2}/>
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted">
              <input type="checkbox" checked={form.is_rtl} onChange={(e) => setForm({ ...form, is_rtl: e.target.checked })}/> {tr("Right-to-left")}
            </label>
            <div className="flex gap-2">
              <button className="rm-btn rm-btn-primary" type="submit">{editing ? tr("Update") : tr("Add language")}</button>
              {editing && <button type="button" className="rm-btn rm-btn-ghost" onClick={() => { setEditing(null); setForm(EMPTY); }}>{tr("Cancel")}</button>}
            </div>
          </form>
        </div>

        <div className="w-full min-w-0 flex-1 space-y-6">
          <div className="rm-admin-card overflow-x-auto">
            {loading ? <Spinner /> : items.length === 0 ? <EmptyState>{tr("No languages yet.")}</EmptyState> : (
              <table className="rm-table">
                <thead><tr><th>{tr("Language")}</th><th>{tr("Code")}</th><th>{tr("Locale")}</th><th>{tr("Default")}</th><th className="w-40">{tr("Actions")}</th></tr></thead>
                <tbody>
                  {items.map((l) => (<tr key={l.id}>
                      <td>
                        <span className="font-semibold">{l.name}</span>
                        {Number(l.is_rtl) === 1 && <span className="text-xs text-rm-muted ms-2">{tr("RTL")}</span>}
                        {!Number(l.active) && <span className="text-xs text-rm-red ms-2">{tr("inactive")}</span>}
                      </td>
                      <td className="text-rm-muted text-xs">{l.slug}</td>
                      <td className="text-rm-muted text-xs">{l.locale}</td>
                      <td>
                        {settings.default_language === l.slug
                            ? <span className="ry-badge">{tr("Default")}</span>
                            : <button className="text-xs text-rm-blue hover:underline" onClick={() => setDefault(l.slug)}>{tr("Make default")}</button>}
                      </td>
                      <td>
                        <div className="flex gap-2 text-xs">
                          <button onClick={() => startEdit(l)} className="hover:text-rm-blue">{tr("Edit")}</button>
                          <button onClick={() => remove(l.id)} className="hover:text-rm-red">{tr("Delete")}</button>
                        </div>
                      </td>
                    </tr>))}
                </tbody>
              </table>)}
          </div>

          <div className="rm-admin-card p-4">
            <h3 className="font-semibold text-sm mb-3">{tr("URL modifications")}</h3>
            <p className="text-xs text-rm-muted mb-3">{tr("How the language appears in public URLs.")}</p>
            <label className="block text-xs text-rm-muted mb-2">{tr("URL mode")}
              <select className="rm-input mt-1" value={settings.force_lang ?? 1} onChange={(e) => saveUrlSettings({ force_lang: Number(e.target.value) })}>
                <option value={0}>{tr("Language set from content (no prefix)")}</option>
                <option value={1}>{tr("Language from directory name (/fa/…)")}</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted py-1">
              <input type="checkbox" checked={settings.hide_default !== false} onChange={(e) => saveUrlSettings({ hide_default: e.target.checked })}/>
              {tr("Hide language code for the default language")}
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted py-1">
              <input type="checkbox" checked={settings.browser_detect === true} onChange={(e) => saveUrlSettings({ browser_detect: e.target.checked })}/>
              {tr("Detect browser language")}
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted py-1">
              <input type="checkbox" checked={settings.media_support === true} onChange={(e) => saveUrlSettings({ media_support: e.target.checked })}/>
              {tr("Translate media")}
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted py-1">
              <input type="checkbox" checked={settings.sync_post_meta !== false} onChange={(e) => saveUrlSettings({ sync_post_meta: e.target.checked })}/>
              {tr("Synchronize metadata between translations")}
            </label>
          </div>
        </div>
      </div>
    </div>);
}
