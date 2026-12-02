"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { PageHeader, Spinner, Notice, EmptyState } from "./ui";

interface Service {
    id: number;
    name: string;
    slug: string;
    kind: "deepl" | "google" | "llm";
    base_url: string;
    model: string;
    settings: Record<string, any>;
    active: number;
    is_default: number;
    has_key: boolean;
    usage?: { character_count: number };
}

const EMPTY = {
    name: "", kind: "llm" as "llm" | "deepl" | "google", base_url: "", api_key: "", model: "",
    formality: "default", temperature: 0.2, active: true, is_default: false,
};

const LLM_PRESETS: Array<{ label: string; base: string; model: string }> = [
    { label: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
    { label: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
    { label: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
    { label: "Groq", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
    { label: "Ollama (local)", base: "http://localhost:11434/v1", model: "llama3.1" },
    { label: "LM Studio (local)", base: "http://localhost:1234/v1", model: "local-model" },
];

export default function TranslationServices() {
    const { t: tr } = useI18n();
    const [items, setItems] = useState<Service[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [form, setForm] = useState({ ...EMPTY });
    const [editing, setEditing] = useState<Service | null>(null);
    const [testing, setTesting] = useState<number | null>(null);

    async function load() {
        setLoading(true);
        try {
            setItems(await api<Service[]>("/api/content/translation-services"));
        }
        catch (e: any) {
            setError(e.message);
        }
        setLoading(false);
    }
    useEffect(() => { load(); }, []);

    function resetForm() {
        setEditing(null);
        setForm({ ...EMPTY });
    }

    function startEdit(s: Service) {
        setEditing(s);
        setForm({
            name: s.name, kind: s.kind, base_url: s.base_url, api_key: "", model: s.model,
            formality: s.settings?.formality || "default",
            temperature: Number(s.settings?.temperature ?? 0.2),
            active: !!s.active, is_default: !!s.is_default,
        });
    }

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setError("");
        setMsg("");
        const payload: any = {
            name: form.name, kind: form.kind, base_url: form.base_url, model: form.model,
            active: form.active, is_default: form.is_default,
            settings: form.kind === "deepl" ? { formality: form.formality } : form.kind === "google" ? {} : { temperature: form.temperature },
        };
        if (form.api_key) payload.api_key = form.api_key;
        try {
            if (editing) await api(`/api/content/translation-services/${editing.id}`, { method: "PATCH", body: JSON.stringify(payload) });
            else await api("/api/content/translation-services", { method: "POST", body: JSON.stringify(payload) });
            setMsg(tr("Provider saved."));
            resetForm();
            await load();
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    async function remove(id: number) {
        if (!confirm(tr("Delete this provider?"))) return;
        try {
            await api(`/api/content/translation-services/${id}`, { method: "DELETE" });
            await load();
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    async function test(id: number) {
        setTesting(id);
        setMsg("");
        setError("");
        try {
            const r = await api<{ ok: boolean; detail: string }>(`/api/content/translation-services/${id}?test=1`);
            if (r.ok) setMsg(tr("Connection OK. ") + r.detail);
            else setError(r.detail);
        }
        catch (e: any) {
            setError(e.message);
        }
        finally {
            setTesting(null);
        }
    }

    async function makeDefault(id: number) {
        try {
            await api(`/api/content/translation-services/${id}`, { method: "PATCH", body: JSON.stringify({ is_default: true }) });
            await load();
        }
        catch (e: any) {
            setError(e.message);
        }
    }

    return (<div>
      <PageHeader title={tr("Machine translation")}/>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <div className="flex flex-col lg:flex-row gap-6 items-start">
        <div className="w-full lg:w-96 shrink-0 rm-admin-card p-4">
          <h3 className="font-semibold text-sm mb-3">{editing ? tr("Edit provider") : tr("Add provider")}</h3>
          <form onSubmit={submit} className="space-y-3">
            <label className="block text-xs text-rm-muted">{tr("Name")}
              <input className="rm-input mt-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={tr("My LLM")} required/>
            </label>
            <label className="block text-xs text-rm-muted">{tr("Type")}
              <select className="rm-input mt-1" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as any })}>
                <option value="llm">{tr("Language model (OpenAI-compatible)")}</option>
                <option value="deepl">{tr("DeepL")}</option>
                <option value="google">{tr("Google Cloud Translation")}</option>
              </select>
            </label>

            {form.kind === "llm" && (<>
              <label className="block text-xs text-rm-muted">{tr("Base URL")}
                <input className="rm-input mt-1" value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} placeholder="https://api.openai.com/v1"/>
              </label>
              <div className="flex flex-wrap gap-1">
                {LLM_PRESETS.map((p) => (<button key={p.label} type="button" className="rm-btn rm-btn-ghost text-[11px] py-1" onClick={() => setForm({ ...form, base_url: p.base, model: p.model })}>{tr(p.label)}</button>))}
              </div>
              <label className="block text-xs text-rm-muted">{tr("Model")}
                <input className="rm-input mt-1" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="gpt-4o-mini"/>
              </label>
              <label className="block text-xs text-rm-muted">{tr("Temperature")}
                <input className="rm-input mt-1" type="number" min={0} max={1} step={0.1} value={form.temperature} onChange={(e) => setForm({ ...form, temperature: Number(e.target.value) })}/>
              </label>
            </>)}

            {form.kind === "deepl" && (<label className="block text-xs text-rm-muted">{tr("Formality")}
              <select className="rm-input mt-1" value={form.formality} onChange={(e) => setForm({ ...form, formality: e.target.value })}>
                <option value="default">{tr("Default")}</option>
                <option value="prefer_more">{tr("More formal")}</option>
                <option value="prefer_less">{tr("Less formal")}</option>
              </select>
            </label>)}

            {form.kind === "google" && (<label className="block text-xs text-rm-muted">{tr("Base URL (optional)")}
              <input className="rm-input mt-1" value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} placeholder="https://translation.googleapis.com"/>
            </label>)}

            <label className="block text-xs text-rm-muted">{tr("API key")}
              <input className="rm-input mt-1" type="password" value={form.api_key} onChange={(e) => setForm({ ...form, api_key: e.target.value })} placeholder={editing?.has_key ? tr("•••••••• (unchanged)") : ""} autoComplete="new-password"/>
            </label>

            <label className="flex items-center gap-2 text-xs text-rm-muted">
              <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })}/> {tr("Active")}
            </label>
            <label className="flex items-center gap-2 text-xs text-rm-muted">
              <input type="checkbox" checked={form.is_default} onChange={(e) => setForm({ ...form, is_default: e.target.checked })}/> {tr("Use by default")}
            </label>

            <div className="flex gap-2">
              <button className="rm-btn rm-btn-primary" type="submit">{editing ? tr("Update") : tr("Add provider")}</button>
              {editing && <button type="button" className="rm-btn rm-btn-ghost" onClick={resetForm}>{tr("Cancel")}</button>}
            </div>
          </form>
        </div>

        <div className="w-full min-w-0 flex-1 rm-admin-card overflow-x-auto">
          {loading ? <Spinner /> : items.length === 0 ? <EmptyState>{tr("No providers yet. Add an OpenAI-compatible endpoint or DeepL to start translating.")}</EmptyState> : (
            <table className="rm-table">
              <thead><tr><th>{tr("Provider")}</th><th>{tr("Type")}</th><th>{tr("Model / endpoint")}</th><th>{tr("Usage")}</th><th>{tr("Default")}</th><th className="w-52">{tr("Actions")}</th></tr></thead>
              <tbody>
                {items.map((s) => (<tr key={s.id}>
                    <td>
                      <span className="font-semibold">{s.name}</span>
                      {!s.active && <span className="text-xs text-rm-red ms-2">{tr("inactive")}</span>}
                      {!s.has_key && <span className="text-xs text-rm-muted ms-2">({tr("no key")})</span>}
                    </td>
                    <td className="text-xs text-rm-muted">{s.kind === "deepl" ? "DeepL" : s.kind === "google" ? "Google" : tr("Language model")}</td>
                    <td className="text-xs text-rm-muted truncate max-w-[220px]">{s.kind === "llm" ? `${s.model || "—"} · ${s.base_url || tr("default")}` : s.kind === "google" ? s.base_url || "translation.googleapis.com" : s.base_url || "api.deepl.com"}</td>
                    <td className="text-xs text-rm-muted">{s.usage ? `${(s.usage.character_count || 0).toLocaleString()} ${tr("chars")}` : "—"}</td>
                    <td>{s.is_default ? <span className="ry-badge">{tr("Default")}</span> : <button className="text-xs text-rm-blue hover:underline" onClick={() => makeDefault(s.id)}>{tr("Make default")}</button>}</td>
                    <td>
                      <div className="flex gap-2 text-xs">
                        <button onClick={() => test(s.id)} disabled={testing === s.id} className="hover:text-rm-blue">{testing === s.id ? tr("Testing…") : tr("Test")}</button>
                        <button onClick={() => startEdit(s)} className="hover:text-rm-blue">{tr("Edit")}</button>
                        <button onClick={() => remove(s.id)} className="hover:text-rm-red">{tr("Delete")}</button>
                      </div>
                    </td>
                  </tr>))}
              </tbody>
            </table>)}
        </div>
      </div>
    </div>);
}
