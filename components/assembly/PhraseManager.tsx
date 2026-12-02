"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/client";
import { Card, EmptyState, Notice, Spinner } from "@/components/admin/ui";
import { useAssemblyI18n } from "@/components/assembly/AssemblyPhraseProvider";
import type { AssemblyPhrase, AssemblyPhraseLocale } from "@/lib/assembly/phrases";

const KEY_MAX = 160;
const VALUE_MAX = 2000;

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error || "Something went wrong.");
}

export default function PhraseManager() {
  const { locale: currentLocale, t: tr, refreshPhrases } = useAssemblyI18n();
  const [locale, setLocale] = useState<AssemblyPhraseLocale>(currentLocale);
  const [phrases, setPhrases] = useState<AssemblyPhrase[]>([]);
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState({ key: "", value: "" });
  const [editingKey, setEditingKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const data = await api<{ locale: AssemblyPhraseLocale; phrases: AssemblyPhrase[] }>(
        `/api/assembly/phrases?locale=${encodeURIComponent(locale)}`,
        signal ? { signal } : undefined,
      );
      if (!signal?.aborted) setPhrases(Array.isArray(data.phrases) ? data.phrases : []);
    } catch (reason) {
      if (!signal?.aborted) setError(errorMessage(reason));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey]);

  useEffect(() => {
    setLocale(currentLocale);
    setFilter("");
    setMessage("");
    setError("");
    setDraft({ key: "", value: "" });
    setEditingKey("");
  }, [currentLocale]);

  const visible = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    if (!query) return phrases;
    return phrases.filter((phrase) => `${phrase.key} ${phrase.value}`.toLocaleLowerCase().includes(query));
  }, [filter, phrases]);

  const resetDraft = () => {
    setDraft({ key: "", value: "" });
    setEditingKey("");
  };

  const changeLocale = (next: AssemblyPhraseLocale) => {
    setLocale(next);
    setFilter("");
    setMessage("");
    setError("");
    resetDraft();
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const key = draft.key.trim();
    const value = draft.value.trim();
    if (!key || !value || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/api/assembly/phrases", {
        method: "POST",
        body: JSON.stringify({ action: "save", locale, key, value }),
      });
      setMessage(editingKey ? tr("Phrase updated") : tr("Phrase created"));
      resetDraft();
      setRefreshKey((current) => current + 1);
      if (locale === currentLocale) await refreshPhrases().catch(() => undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (phrase: AssemblyPhrase) => {
    if (busy || !confirm(tr(`Delete phrase “{0}”?`, { "0": phrase.key }))) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const params = new URLSearchParams({ locale: phrase.locale, key: phrase.key });
      await api(`/api/assembly/phrases?${params.toString()}`, { method: "DELETE" });
      if (editingKey === phrase.key) resetDraft();
      setMessage(tr("Phrase deleted"));
      setRefreshKey((current) => current + 1);
      if (phrase.locale === currentLocale) await refreshPhrases().catch(() => undefined);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return <>
    {error ? <Notice type="error">{error}</Notice> : null}
    {message ? <Notice type="success">{message}</Notice> : null}
    <Card title={editingKey ? "Edit phrase" : "Add phrase"}>
      <form onSubmit={save} className="grid gap-3">
        <div className="grid gap-3 md:grid-cols-[220px_1fr]">
          <label>{tr("Locale")}
            <select className="ry-input" data-testid="assembly-phrase-locale" value={locale} disabled={busy} onChange={(event) => changeLocale(event.target.value as AssemblyPhraseLocale)}>
              <option value="en">{tr("English")}</option>
              <option value="fa">{tr("Persian")}</option>
            </select>
          </label>
          <label>{tr("Phrase key")}
            <input className="ry-input" data-testid="assembly-phrase-key" value={draft.key} readOnly={!!editingKey} maxLength={KEY_MAX} required onChange={(event) => setDraft({ ...draft, key: event.target.value })} placeholder={tr("Original English label")} />
          </label>
        </div>
        <label>{tr("Override value")}
          <textarea className="ry-input" data-testid="assembly-phrase-value" value={draft.value} dir={locale === "fa" ? "rtl" : "ltr"} rows={3} maxLength={VALUE_MAX} required onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
        </label>
        <p className="text-xs text-rm-muted">{tr("Keys must match the original Assembly label exactly. Overrides affect Assembly only.")}</p>
        <div className="flex gap-2">
          <button type="submit" className="rm-btn primary" data-testid="assembly-phrase-save" disabled={busy || !draft.key.trim() || !draft.value.trim()}>{tr(editingKey ? "Update phrase" : "Add phrase")}</button>
          {editingKey ? <button type="button" className="rm-btn" disabled={busy} onClick={resetDraft}>{tr("Cancel")}</button> : null}
        </div>
      </form>
    </Card>
    <Card title="Assembly phrases" className="mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <label className="flex-1">{tr("Filter phrases")}
          <input className="ry-input" data-testid="assembly-phrase-filter" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={tr("Search keys or values")} />
        </label>
        <span className="text-sm text-rm-muted">{tr("Showing")} {visible.length} {tr("of")} {phrases.length}</span>
      </div>
      {loading ? <Spinner /> : visible.length ? <div className="overflow-x-auto"><table className="rm-table">
        <thead><tr><th>{tr("Phrase key")}</th><th>{tr("Override value")}</th><th>{tr("Actions")}</th></tr></thead>
        <tbody>{visible.map((phrase) => <tr key={phrase.id} data-testid={`assembly-phrase-${phrase.id}`}>
          <td><code className="break-all">{phrase.key}</code></td>
          <td><span dir={phrase.locale === "fa" ? "rtl" : "ltr"}>{phrase.value}</span></td>
          <td><div className="flex gap-2">
            <button type="button" className="rm-btn small" data-testid={`assembly-phrase-edit-${phrase.id}`} disabled={busy} onClick={() => { setEditingKey(phrase.key); setDraft({ key: phrase.key, value: phrase.value }); setMessage(""); }}>{tr("Edit")}</button>
            <button type="button" className="rm-btn small" data-testid={`assembly-phrase-delete-${phrase.id}`} disabled={busy} onClick={() => void remove(phrase)}>{tr("Delete")}</button>
          </div></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState>{tr(filter ? "No phrases match this filter." : "No phrases have been added for this locale.")}</EmptyState>}
    </Card>
  </>;
}
