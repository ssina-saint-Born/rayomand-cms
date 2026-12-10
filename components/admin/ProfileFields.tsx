"use client";
import { useI18n } from "@/components/LanguageProvider";
import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { PageHeader, Notice, Card, Spinner } from "./ui";

const KIND_LABELS: Record<string, string> = {
  text: "Short text",
  longtext: "Long text",
  number: "Number",
  date: "Date",
  select: "Dropdown",
  checkbox: "Yes / No",
};

interface Field {
  id: number;
  key: string;
  label: string;
  kind: string;
  help_text: string;
  required: boolean;
  on_register: boolean;
  on_dashboard: boolean;
  choices: string[];
  sort_order: number;
}

interface Draft {
  id: number | null;
  label: string;
  kind: string;
  help_text: string;
  required: boolean;
  on_register: boolean;
  on_dashboard: boolean;
  choicesText: string;
}

const EMPTY: Draft = {
  id: null, label: "", kind: "text", help_text: "",
  required: false, on_register: true, on_dashboard: true, choicesText: "",
};

/**
 * The owner decides what the site asks its visitors for. No code, no schema —
 * each field becomes a question on the sign-up form and in the user dashboard.
 */
export default function ProfileFields() {
  const { t: tr } = useI18n();
  const [fields, setFields] = useState<Field[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ fields: Field[] }>("/api/access/profile-fields");
      setFields(data.fields || []);
    } catch (error: any) {
      setMsg({ type: "error", text: error.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!draft) return;
    const label = draft.label.trim();
    if (!label) { setMsg({ type: "error", text: "Give the question a name." }); return; }
    const choices = draft.kind === "select"
      ? draft.choicesText.split(/[,\n]/).map((c) => c.trim()).filter(Boolean)
      : [];
    if (draft.kind === "select" && !choices.length) {
      setMsg({ type: "error", text: "A dropdown needs at least one option." });
      return;
    }
    setBusy(true);
    try {
      const payload = {
        label, kind: draft.kind, help_text: draft.help_text.trim(),
        required: draft.required, on_register: draft.on_register, on_dashboard: draft.on_dashboard,
        ...(draft.kind === "select" ? { choices } : {}),
      };
      if (draft.id) await api(`/api/access/profile-fields`, { method: "PATCH", body: JSON.stringify({ id: draft.id, ...payload }) });
      else await api(`/api/access/profile-fields`, { method: "POST", body: JSON.stringify(payload) });
      setDraft(null);
      setMsg({ type: "success", text: draft.id ? "Question updated." : "Question added." });
      await load();
    } catch (error: any) {
      setMsg({ type: "error", text: error.message });
    } finally {
      setBusy(false);
    }
  }

  async function remove(field: Field) {
    if (!confirm(`Remove the question "${field.label}"? Answers already given will no longer be shown.`)) return;
    setBusy(true);
    try {
      await api(`/api/access/profile-fields?id=${field.id}`, { method: "DELETE" });
      setMsg({ type: "success", text: "Question removed." });
      await load();
    } catch (error: any) {
      setMsg({ type: "error", text: error.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={tr("Sign-up questions")}
        action={<button className="rm-btn rm-btn-primary" onClick={() => setDraft({ ...EMPTY })} disabled={busy}>{tr("Add question")}</button>}
      />
      <p className="max-w-3xl text-sm leading-relaxed text-rm-muted">
        {tr("Anything you add here appears on the site's sign-up form and in each member's dashboard. A front-end built from the CMS documentation picks these up on its own, so you never touch code.")}
      </p>
      {msg && <Notice type={msg.type === "success" ? "success" : "error"}>{msg.text}</Notice>}

      {draft && (
        <Card title={draft.id ? tr("Edit question") : tr("New question")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-rm-muted mb-1">{tr("Question")}</label>
              <input className="rm-input w-full" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder={tr("City")} />
            </div>
            <div>
              <label className="block text-xs font-medium text-rm-muted mb-1">{tr("Answer type")}</label>
              <select className="rm-input w-full" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>
                {Object.entries(KIND_LABELS).map(([kind, label]) => <option key={kind} value={kind}>{tr(label)}</option>)}
              </select>
            </div>
            {draft.kind === "select" && (
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-rm-muted mb-1">{tr("Options, one per line")}</label>
                <textarea className="rm-input w-full" rows={3} value={draft.choicesText} onChange={(e) => setDraft({ ...draft, choicesText: e.target.value })} />
              </div>
            )}
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-rm-muted mb-1">{tr("Hint shown under the question")}</label>
              <input className="rm-input w-full" value={draft.help_text} onChange={(e) => setDraft({ ...draft, help_text: e.target.value })} />
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.required} onChange={(e) => setDraft({ ...draft, required: e.target.checked })} />{tr("Must be answered")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.on_register} onChange={(e) => setDraft({ ...draft, on_register: e.target.checked })} />{tr("On the sign-up form")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.on_dashboard} onChange={(e) => setDraft({ ...draft, on_dashboard: e.target.checked })} />{tr("In the member dashboard")}</label>
          </div>
          <div className="mt-5 flex gap-2">
            <button className="rm-btn rm-btn-primary" onClick={save} disabled={busy}>{tr(draft.id ? "Save changes" : "Add question")}</button>
            <button className="rm-btn rm-btn-secondary" onClick={() => setDraft(null)} disabled={busy}>{tr("Cancel")}</button>
          </div>
        </Card>
      )}

      <Card title={tr("Questions on your site")}>
        {loading ? <Spinner /> : fields.length === 0 ? (
          <div className="p-6 text-sm text-rm-muted">
            {tr("No questions yet. The sign-up form only asks for a username, an email and a password.")}
          </div>
        ) : (
          <table className="rm-table">
            <thead><tr><th>{tr("Question")}</th><th>{tr("Type")}</th><th>{tr("Must answer")}</th><th>{tr("Sign-up")}</th><th>{tr("Dashboard")}</th><th /></tr></thead>
            <tbody>
              {fields.map((field) => (
                <tr key={field.id}>
                  <td>
                    <div className="font-medium">{field.label}</div>
                    <div className="text-xs text-rm-muted" dir="ltr">{field.key}</div>
                    {field.help_text && <div className="text-xs text-rm-muted mt-1">{field.help_text}</div>}
                  </td>
                  <td className="text-xs">{tr(KIND_LABELS[field.kind] || field.kind)}</td>
                  <td className="text-xs">{field.required ? tr("Yes") : tr("No")}</td>
                  <td className="text-xs">{field.on_register ? tr("Yes") : tr("No")}</td>
                  <td className="text-xs">{field.on_dashboard ? tr("Yes") : tr("No")}</td>
                  <td className="text-right whitespace-nowrap">
                    <button className="rm-btn rm-btn-secondary text-xs" onClick={() => setDraft({
                      id: field.id, label: field.label, kind: field.kind, help_text: field.help_text,
                      required: field.required, on_register: field.on_register, on_dashboard: field.on_dashboard,
                      choicesText: field.choices.join("\n"),
                    })} disabled={busy}>{tr("Edit")}</button>{" "}
                    <button className="rm-btn rm-btn-secondary text-xs" onClick={() => remove(field)} disabled={busy}>{tr("Remove")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}