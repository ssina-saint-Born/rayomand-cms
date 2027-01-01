"use client";

import { useI18n } from "@/components/LanguageProvider";
import { useEffect, useRef, useState, useCallback } from "react";

type ViewBase = "posts" | "products" | "media";
type ViewDisplay = "list" | "table" | "grid";
type ViewAccess = "editor" | "authenticated" | "public";
type PagerType = "full" | "simple" | "none";
type FieldKind = "native" | "relationship" | "custom";
type Operator = "=" | "!=" | "contains" | ">" | "<" | "in" | "empty";

interface FieldSpec { field: string; label?: string; }
interface FilterSpec { field: string; operator: Operator; value?: unknown; exposed: boolean; label?: string; }
interface SortSpec { field: string; direction: "asc" | "desc"; }
interface ViewRow {
  id: number;
  machine_name: string;
  label: string;
  base: ViewBase;
  display: ViewDisplay;
  query: Record<string, unknown>;
  fields: FieldSpec[];
  filters: FilterSpec[];
  sorts: SortSpec[];
  pager: { type: PagerType; per_page: number };
  access: ViewAccess;
  published: boolean;
  created_at: string;
  updated_at: string;
}
interface CatalogField {
  field: string;
  label: string;
  kind: FieldKind;
  value_type: "text" | "integer" | "decimal" | "boolean" | "datetime";
  multiple?: boolean;
  content_types?: string[];
}
interface RenderColumn { field: string; label: string; kind: FieldKind; field_type: string; }
interface RenderResult {
  items: Record<string, unknown>[];
  total: number;
  pages: number;
  page: number;
  per_page: number;
  display: ViewDisplay;
  pager: { type: PagerType; per_page: number };
  columns: RenderColumn[];
  exposed_filters: Array<{ field: string; label: string; operator: Operator; kind: FieldKind }>;
}

const EMPTY_CATALOGS: Record<ViewBase, CatalogField[]> = { posts: [], products: [], media: [] };
const BASE_LABELS: Record<ViewBase, string> = { posts: "Posts", products: "Products", media: "Media" };
const DEFAULT_FIELDS: Record<ViewBase, string[]> = {
  posts: ["id", "title", "status", "created_at"],
  products: ["id", "name", "status", "price"],
  media: ["id", "title", "filename", "mime"],
};
const ALL_OPERATORS: Operator[] = ["=", "!=", "contains", ">", "<", "in", "empty"];

function defaultFields(base: ViewBase): FieldSpec[] {
  return DEFAULT_FIELDS[base].map((field) => ({ field }));
}

function operatorsFor(field: CatalogField | undefined): Operator[] {
  if (!field) return ALL_OPERATORS;
  if (field.value_type === "boolean") return ["=", "!=", "in", "empty"];
  if (field.value_type === "text") return ALL_OPERATORS;
  return ["=", "!=", ">", "<", "in", "empty"];
}

function emptyFilterValue(field: CatalogField | undefined): unknown {
  if (field?.value_type === "integer" || field?.value_type === "decimal") return "0";
  if (field?.value_type === "boolean") return "true";
  if (field?.value_type === "datetime") return new Date().toISOString();
  return "";
}

function preferredFilterField(base: ViewBase, fields: CatalogField[]): CatalogField | undefined {
  const labelField = base === "products" ? "name" : "title";
  return fields.find((field) => field.field === labelField) || fields.find((field) => field.value_type === "text") || fields[0];
}

function moveItem<T>(items: T[], index: number, direction: -1 | 1): T[] {
  const target = index + direction;
  if (target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function valueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(valueText).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.length ? value.map(displayValue).join(", ") : "—";
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

export default function ViewsAdmin() {
  const { t: tr } = useI18n();
  const [items, setItems] = useState<ViewRow[]>([]);
  const [catalogs, setCatalogs] = useState<Record<ViewBase, CatalogField[]>>(EMPTY_CATALOGS);
  const [draft, setDraft] = useState<ViewRow | null>(null);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<RenderResult | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [filterValues, setFilterValues] = useState<Record<string, string>>({});
  const [newLabel, setNewLabel] = useState("");
  const [newMachine, setNewMachine] = useState("");
  const [newBase, setNewBase] = useState<ViewBase>("posts");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/modeling/views?catalog=1");
      const data = await response.json();
      if (!response.ok) throw new Error(tr(data.error || "Failed to load views."));
      setItems(data.items || []);
      setCatalogs(data.fields || EMPTY_CATALOGS);
    }
    catch (e: any) {
      setError(e.message);
    }
  }, [tr]);

  useEffect(() => { void load(); }, [load]);

  function patchDraft(patch: Partial<ViewRow>) {
    setDraft((current) => current ? { ...current, ...patch } : current);
    setDirty(true);
    setNotice("");
  }

  function fieldDefinition(field: string): CatalogField | undefined {
    return draft ? catalogs[draft.base].find((entry) => entry.field === field) : undefined;
  }

  function fieldLabel(field: CatalogField | RenderColumn): string {
    const contentTypes = "content_types" in field ? field.content_types : undefined;
    const suffix = field.kind === "custom" && contentTypes?.length ? ` — ${contentTypes.join(", ")}` : "";
    return `${field.kind === "custom" ? field.label : tr(field.label)}${suffix}`;
  }

  async function openView(view: ViewRow) {
    if (dirty && !window.confirm(tr("Discard unsaved changes?"))) return;
    setError("");
    setNotice("");
    setDraft({ ...view });
    setDirty(false);
    setPreview(null);
    setPreviewPage(1);
    setFilterValues({});
    await refreshPreview(view.id, 1, {});
  }

  async function refreshPreview(id: number, page: number, values: Record<string, string>) {
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams();
      if (page > 1) query.set("page", String(page));
      for (const [field, value] of Object.entries(values)) {
        if (value !== "") query.set(field, value);
      }
      const response = await fetch(`/api/modeling/views/${id}/render?${query.toString()}`);
      const data = await response.json();
      if (!response.ok) throw new Error(tr(data.error || "Render failed."));
      setPreview(data);
      setPreviewPage(data.page || page);
    }
    catch (e: any) {
      setError(e.message);
    }
    finally {
      setBusy(false);
    }
  }

  async function createView() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/modeling/views", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_name: newMachine, label: newLabel, base: newBase }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(tr(data.error || "Failed to create view."));
      setItems((current) => [data, ...current]);
      setNewLabel("");
      setNewMachine("");
      await openView(data);
    }
    catch (e: any) {
      setError(e.message);
    }
    finally {
      setBusy(false);
    }
  }

  async function saveView() {
    if (!draft) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/modeling/views/${draft.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(tr(data.error || "Failed to save view."));
      setDraft(data);
      setItems((current) => current.map((view) => view.id === data.id ? data : view));
      setDirty(false);
      setNotice(tr("View saved."));
      // A failed preview refresh must not make a successful save look failed.
      // Refresh inline (not via refreshPreview) so this save owns the busy lock.
      try {
        const query = new URLSearchParams();
        for (const [field, value] of Object.entries(filterValues)) {
          if (value !== "") query.set(field, value);
        }
        const previewResponse = await fetch(`/api/modeling/views/${data.id}/render?${query.toString()}`);
        const previewData = await previewResponse.json();
        if (previewResponse.ok) {
          setPreview(previewData);
          setPreviewPage(previewData.page || 1);
        }
        else {
          setPreview(null);
        }
      }
      catch {
        setPreview(null);
      }
    }
    catch (e: any) {
      setError(e.message);
    }
    finally {
      setBusy(false);
    }
  }

  async function removeView(view: ViewRow) {
    if (!window.confirm(tr("Delete this view?"))) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/modeling/views/${view.id}`, { method: "DELETE" });
      const data = await response.json();
      if (!response.ok) throw new Error(tr(data.error || "Failed to delete view."));
      if (draft?.id === view.id) {
        setDraft(null);
        setPreview(null);
        setDirty(false);
      }
      await load();
    }
    catch (e: any) {
      setError(e.message);
    }
    finally {
      setBusy(false);
    }
  }

  function changeBase(base: ViewBase) {
    if (!draft) return;
    patchDraft({ base, fields: defaultFields(base), filters: [], sorts: [], query: {} });
  }

  function addSelectedField(field: string) {
    if (!draft || !field || draft.fields.some((entry) => entry.field === field)) return;
    patchDraft({ fields: [...draft.fields, { field }] });
  }

  function updateSelectedField(index: number, patch: Partial<FieldSpec>) {
    if (!draft) return;
    patchDraft({ fields: draft.fields.map((field, position) => position === index ? { ...field, ...patch } : field) });
  }

  function updateFilter(index: number, patch: Partial<FilterSpec>) {
    if (!draft) return;
    patchDraft({ filters: draft.filters.map((filter, position) => position === index ? { ...filter, ...patch } : filter) });
  }

  function filterInputValue(filter: FilterSpec): string {
    return valueText(filter.value);
  }

  function setFilterInput(index: number, value: string) {
    if (!draft) return;
    const filter = draft.filters[index];
    updateFilter(index, { value: filter.operator === "in" ? value.split(",").map((part) => part.trim()) : value });
  }

  function updateSort(index: number, patch: Partial<SortSpec>) {
    if (!draft) return;
    patchDraft({ sorts: draft.sorts.map((sort, position) => position === index ? { ...sort, ...patch } : sort) });
  }

  function renderPreview() {
    if (!preview) return <p className="text-sm text-rm-muted">{tr("Save the view to render a live preview.")}</p>;
    if (!preview.items.length) return <p className="text-sm text-rm-muted py-6">{tr("No matching records.")}</p>;
    if (preview.display === "table") {
      return (
        <div className="overflow-x-auto border border-rm-border rounded-lg">
          <table className="w-full text-sm">
            <thead className="bg-rm-gray text-rm-dark"><tr>
              {preview.columns.map((column) => <th key={column.field} className="text-start px-3 py-2 whitespace-nowrap">{fieldLabel(column)}</th>)}
            </tr></thead>
            <tbody>{preview.items.map((item, index) => <tr key={String(item.id ?? index)} className="border-t border-rm-border">
              {preview.columns.map((column) => <td key={column.field} className="px-3 py-2 align-top max-w-80 truncate" title={displayValue(item[column.field])}>{displayValue(item[column.field])}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      );
    }
    if (preview.display === "grid") {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {preview.items.map((item, index) => <article key={String(item.id ?? index)} className="border border-rm-border rounded-lg p-4 min-w-0">
            {preview.columns.map((column, position) => <div key={column.field} className={position === 0 ? "font-semibold text-rm-dark mb-2" : "text-xs text-rm-muted mt-1"}>
              {position > 0 && <span className="me-1">{fieldLabel(column)}:</span>}{displayValue(item[column.field])}
            </div>)}
          </article>)}
        </div>
      );
    }
    return (
      <ul className="divide-y divide-rm-border border border-rm-border rounded-lg">
        {preview.items.map((item, index) => <li key={String(item.id ?? index)} className="p-4">
          <div className="font-medium text-rm-dark mb-2">{displayValue(item[preview.columns[0]?.field])}</div>
          <dl className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-2">
            {preview.columns.slice(1).map((column) => <div key={column.field} className="min-w-0">
              <dt className="text-xs text-rm-muted">{fieldLabel(column)}</dt>
              <dd className="text-sm truncate" title={displayValue(item[column.field])}>{displayValue(item[column.field])}</dd>
            </div>)}
          </dl>
        </li>)}
      </ul>
    );
  }

  const availableFields = draft ? catalogs[draft.base] : [];
  const fieldGroups: Array<{ label: string; kind: FieldKind }> = [
    { label: tr("Native fields"), kind: "native" },
    { label: tr("Relationships"), kind: "relationship" },
    { label: tr("Custom fields"), kind: "custom" },
  ];

  return (
    <div className="p-4 md:p-6 max-w-[1600px] mx-auto">
      <div className="mb-6">
        <p className="ry-eyebrow">{tr("Modeling")}</p>
        <h1 className="text-2xl font-bold text-rm-dark">{tr("Views Builder")}</h1>
        <p className="text-sm text-rm-muted mt-1">{tr("Build reusable queries and choose how their results are displayed.")}</p>
      </div>

      <section className="rm-admin-card p-4 mb-5">
        <h2 className="font-semibold text-rm-dark mb-3">{tr("New view")}</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">{tr("Label")}
            <input className="rm-input block mt-1" value={newLabel} onChange={(event) => setNewLabel(event.target.value)} placeholder={tr("Latest posts")} />
          </label>
          <label className="text-sm">{tr("Machine name")}
            <input
              className="rm-input block mt-1 font-mono"
              value={newMachine}
              dir="ltr"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode="text"
              pattern="[a-z][a-z0-9_]{0,63}"
              maxLength={64}
              onChange={(event) => setNewMachine(event.target.value.toLowerCase())}
              placeholder="latest_posts"
            />
          </label>
          <label className="text-sm">{tr("Base")}
            <select className="rm-input block mt-1" value={newBase} onChange={(event) => setNewBase(event.target.value as ViewBase)}>
              {(Object.keys(BASE_LABELS) as ViewBase[]).map((base) => <option key={base} value={base}>{tr(BASE_LABELS[base])}</option>)}
            </select>
          </label>
          <button type="button" className="rm-btn rm-btn-primary" disabled={busy || !newLabel.trim() || !newMachine.trim()} onClick={createView}>{tr("Create view")}</button>
        </div>
      </section>

      {error && <div ref={errorRef} className="ry-notice text-rm-red bg-red-50 mb-4" role="alert">{error}</div>}
      {notice && <div className="ry-notice text-rm-green bg-green-50 mb-4" role="status">{notice}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-[290px_minmax(0,1fr)] gap-5">
        <aside className="rm-admin-card p-4 self-start">
          <h2 className="font-semibold text-rm-dark mb-3">{tr("Saved views")}</h2>
          {items.length === 0 ? <p className="text-sm text-rm-muted">{tr("No views yet.")}</p> : <ul className="space-y-2">
            {items.map((view) => <li key={view.id} className={`border rounded-lg p-3 ${draft?.id === view.id ? "border-rm-blue bg-blue-50" : "border-rm-border"}`}>
              <button type="button" className="text-start w-full" onClick={() => openView(view)}>
                <span className="font-medium text-rm-dark block">{view.label}</span>
                <span className="text-xs text-rm-muted font-mono block" dir="ltr">{view.machine_name}</span>
                <span className="text-xs text-rm-muted block mt-1">{tr(BASE_LABELS[view.base])} · {tr(view.display)} · {tr(view.access)}</span>
                {dirty && draft?.id === view.id && <span className="text-xs text-rm-yellow block">{tr("Unsaved changes")}</span>}
              </button>
              <div className="flex gap-2 mt-2">
                <button type="button" className="text-xs text-rm-blue" onClick={() => openView(view)}>{tr("Edit / preview")}</button>
                <button type="button" className="text-xs text-rm-red ms-auto" disabled={busy} onClick={() => removeView(view)}>{tr("Delete")}</button>
              </div>
            </li>)}
          </ul>}
        </aside>

        {draft ? <main className="space-y-5 min-w-0">
          <section className="rm-admin-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="font-semibold text-rm-dark">{tr("Definition")}</h2>
                <p className="text-xs text-rm-muted font-mono" dir="ltr">#{draft.id} · {draft.machine_name}</p>
              </div>
              <button type="button" className="rm-btn rm-btn-primary" disabled={busy} onClick={saveView}>{tr("Save view")}</button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              <label className="text-sm">{tr("Label")}
                <input className="rm-input block mt-1" value={draft.label} onChange={(event) => patchDraft({ label: event.target.value })} />
              </label>
              <label className="text-sm">{tr("Machine name")}
                <input
                  className="rm-input block mt-1 font-mono"
                  value={draft.machine_name}
                  dir="ltr"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="text"
                  pattern="[a-z][a-z0-9_]{0,63}"
                  maxLength={64}
                  onChange={(event) => patchDraft({ machine_name: event.target.value.toLowerCase() })}
                />
              </label>
              <label className="text-sm">{tr("Base")}
                <select className="rm-input block mt-1" value={draft.base} onChange={(event) => changeBase(event.target.value as ViewBase)}>
                  {(Object.keys(BASE_LABELS) as ViewBase[]).map((base) => <option key={base} value={base}>{tr(BASE_LABELS[base])}</option>)}
                </select>
              </label>
              <label className="text-sm">{tr("Display")}
                <select className="rm-input block mt-1" value={draft.display} onChange={(event) => patchDraft({ display: event.target.value as ViewDisplay })}>
                  <option value="list">{tr("List")}</option><option value="table">{tr("Table")}</option><option value="grid">{tr("Grid")}</option>
                </select>
              </label>
              <label className="text-sm">{tr("Access")}
                <select className="rm-input block mt-1" value={draft.access} onChange={(event) => patchDraft({ access: event.target.value as ViewAccess })}>
                  <option value="editor">{tr("Editor only")}</option><option value="authenticated">{tr("Authenticated users")}</option><option value="public">{tr("Public")}</option>
                </select>
              </label>
              <label className="text-sm">{tr("Pager")}
                <select className="rm-input block mt-1" value={draft.pager.type} onChange={(event) => patchDraft({ pager: { ...draft.pager, type: event.target.value as PagerType } })}>
                  <option value="full">{tr("Full pager")}</option><option value="simple">{tr("Previous / next")}</option><option value="none">{tr("No pager")}</option>
                </select>
              </label>
              <label className="text-sm">{tr("Items per page")}
                <input
                  className="rm-input block mt-1"
                  type="number"
                  min={1}
                  max={100}
                  value={draft.pager.per_page}
                  onChange={(event) => {
                    const value = Math.floor(Number(event.target.value));
                    if (!Number.isFinite(value) || value < 1) return;
                    patchDraft({ pager: { ...draft.pager, per_page: Math.min(100, value) } });
                  }}
                />
              </label>
              <label className="flex items-center gap-2 text-sm mt-6">
                <input type="checkbox" checked={draft.published} onChange={(event) => patchDraft({ published: event.target.checked })} />
                {tr("Published")}
              </label>
            </div>
            {draft.access === "public" && !draft.published && <p className="text-xs text-rm-yellow mt-3">{tr("Public render stays unavailable until this view is published.")}</p>}
          </section>

          <section className="rm-admin-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h2 className="font-semibold text-rm-dark">{tr("Selected fields")}</h2>
              <select className="rm-input max-w-sm" value="" onChange={(event) => addSelectedField(event.target.value)}>
                <option value="">{tr("Add field…")}</option>
                {fieldGroups.map((group) => {
                  const fields = availableFields.filter((field) => field.kind === group.kind && !draft.fields.some((selected) => selected.field === field.field));
                  return fields.length ? <optgroup key={group.kind} label={group.label}>
                    {fields.map((field) => <option key={field.field} value={field.field}>{fieldLabel(field)}</option>)}
                  </optgroup> : null;
                })}
              </select>
            </div>
            {draft.fields.length ? <ol className="space-y-2">
              {draft.fields.map((selection, index) => <li key={selection.field} className="flex flex-wrap items-center gap-2 border border-rm-border rounded-lg p-2">
                <span className="text-xs text-rm-muted w-5">{index + 1}</span>
                <span className="font-mono text-sm min-w-40" dir="ltr">{selection.field}</span>
                <input className="rm-input flex-1 min-w-40" value={selection.label || ""} placeholder={tr("Column label")} onChange={(event) => updateSelectedField(index, { label: event.target.value })} />
                <button type="button" className="rm-btn rm-btn-secondary text-xs" disabled={index === 0} onClick={() => patchDraft({ fields: moveItem(draft.fields, index, -1) })}>{tr("Up")}</button>
                <button type="button" className="rm-btn rm-btn-secondary text-xs" disabled={index === draft.fields.length - 1} onClick={() => patchDraft({ fields: moveItem(draft.fields, index, 1) })}>{tr("Down")}</button>
                <button type="button" className="text-xs text-rm-red" onClick={() => patchDraft({ fields: draft.fields.filter((_, position) => position !== index) })}>{tr("Remove")}</button>
              </li>)}
            </ol> : <p className="text-sm text-rm-muted">{tr("Select at least one field.")}</p>}
          </section>

          <section className="rm-admin-card p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div>
                <h2 className="font-semibold text-rm-dark">{tr("Filters")}</h2>
                <p className="text-xs text-rm-muted">{tr("Fixed filters always apply. Exposed filters accept opt-in query parameters.")}</p>
              </div>
              <button type="button" className="rm-btn rm-btn-secondary" disabled={!availableFields.length || draft.filters.length >= 30} onClick={() => {
                const field = preferredFilterField(draft.base, availableFields)!;
                patchDraft({ filters: [...draft.filters, { field: field.field, operator: "=", value: emptyFilterValue(field), exposed: false }] });
              }}>{tr("Add filter")}</button>
            </div>
            {draft.filters.length ? <div className="space-y-3">
              {draft.filters.map((filter, index) => {
                const definition = fieldDefinition(filter.field);
                return <div key={index} className="border border-rm-border rounded-lg p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rm-badge text-xs ${filter.exposed ? "bg-blue-100 text-rm-blue" : "bg-rm-gray text-rm-muted"}`}>{filter.exposed ? tr("Exposed") : tr("Fixed")}</span>
                    <select className="rm-input flex-1 min-w-44" value={filter.field} onChange={(event) => {
                      const field = event.target.value;
                      const operator = operatorsFor(fieldDefinition(field))[0];
                      updateFilter(index, { field, operator, value: operator === "in" ? [] : emptyFilterValue(fieldDefinition(field)) });
                    }}>
                      {fieldGroups.map((group) => <optgroup key={group.kind} label={group.label}>
                        {availableFields.filter((field) => field.kind === group.kind).map((field) => <option key={field.field} value={field.field}>{fieldLabel(field)}</option>)}
                      </optgroup>)}
                    </select>
                    <select className="rm-input" value={filter.operator} onChange={(event) => updateFilter(index, { operator: event.target.value as Operator, value: event.target.value === "in" ? [] : emptyFilterValue(definition) })}>
                      {operatorsFor(definition).map((operator) => <option key={operator} value={operator}>{operator}</option>)}
                    </select>
                    {filter.operator !== "empty" && <input className="rm-input flex-1 min-w-40" value={filterInputValue(filter)} placeholder={filter.operator === "in" ? tr("Comma-separated values") : tr("Value")} onChange={(event) => setFilterInput(index, event.target.value)} />}
                    <input className="rm-input w-36" value={filter.label || ""} placeholder={tr("Filter label")} onChange={(event) => updateFilter(index, { label: event.target.value })} />
                    <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={filter.exposed} onChange={(event) => updateFilter(index, { exposed: event.target.checked })} />{tr("Expose")}</label>
                    <button type="button" className="text-xs text-rm-red" onClick={() => patchDraft({ filters: draft.filters.filter((_, position) => position !== index) })}>{tr("Remove")}</button>
                  </div>
                </div>;
              })}
            </div> : <p className="text-sm text-rm-muted">{tr("No filters. All records allowed by the access rules will match.")}</p>}
          </section>

          <section className="rm-admin-card p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="font-semibold text-rm-dark">{tr("Sorting")}</h2>
              <button type="button" className="rm-btn rm-btn-secondary" disabled={!availableFields.length || draft.sorts.length >= 10} onClick={() => patchDraft({ sorts: [...draft.sorts, { field: availableFields[0].field, direction: "asc" }] })}>{tr("Add sort")}</button>
            </div>
            {draft.sorts.length ? <div className="space-y-2">
              {draft.sorts.map((sort, index) => <div key={index} className="flex flex-wrap items-center gap-2">
                <select className="rm-input flex-1 min-w-48" value={sort.field} onChange={(event) => updateSort(index, { field: event.target.value })}>
                  {fieldGroups.map((group) => <optgroup key={group.kind} label={group.label}>
                    {availableFields.filter((field) => field.kind === group.kind).map((field) => <option key={field.field} value={field.field}>{fieldLabel(field)}</option>)}
                  </optgroup>)}
                </select>
                <select className="rm-input" value={sort.direction} onChange={(event) => updateSort(index, { direction: event.target.value as "asc" | "desc" })}>
                  <option value="asc">{tr("Ascending")}</option><option value="desc">{tr("Descending")}</option>
                </select>
                <button type="button" className="rm-btn rm-btn-secondary text-xs" disabled={index === 0} onClick={() => patchDraft({ sorts: moveItem(draft.sorts, index, -1) })}>{tr("Up")}</button>
                <button type="button" className="rm-btn rm-btn-secondary text-xs" disabled={index === draft.sorts.length - 1} onClick={() => patchDraft({ sorts: moveItem(draft.sorts, index, 1) })}>{tr("Down")}</button>
                <button type="button" className="text-xs text-rm-red" onClick={() => patchDraft({ sorts: draft.sorts.filter((_, position) => position !== index) })}>{tr("Remove")}</button>
              </div>)}
            </div> : <p className="text-sm text-rm-muted">{tr("Default order: newest ID first.")}</p>}
          </section>

          <section className="rm-admin-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="font-semibold text-rm-dark">{tr("Live preview")}</h2>
                <p className="text-xs text-rm-muted">{tr("Renders the saved definition using the selected display and real records.")}</p>
              </div>
              <button type="button" className="rm-btn rm-btn-secondary" disabled={busy} onClick={() => refreshPreview(draft.id, previewPage, filterValues)}>{busy ? tr("Loading…") : tr("Refresh preview")}</button>
            </div>
            {preview?.exposed_filters.length ? <form className="flex flex-wrap items-end gap-3 mb-4 p-3 bg-rm-gray rounded-lg" onSubmit={(event) => { event.preventDefault(); void refreshPreview(draft.id, 1, filterValues); }}>
              {preview.exposed_filters.map((filter) => <label key={filter.field} className="text-xs">{filter.kind === "custom" ? filter.label : tr(filter.label)}
                <input className="rm-input block mt-1" value={filterValues[filter.field] || ""} placeholder={filter.operator === "in" ? tr("Comma-separated values") : filter.field} onChange={(event) => setFilterValues((current) => ({ ...current, [filter.field]: event.target.value }))} />
              </label>)}
              <button type="submit" className="rm-btn rm-btn-primary" disabled={busy}>{tr("Apply filters")}</button>
            </form> : null}
            {renderPreview()}
            {preview && <div className="flex flex-wrap items-center justify-between gap-3 mt-4 text-sm">
              <span className="text-rm-muted">{tr("Showing {0}–{1} of {2}", { "0": preview.total ? (preview.page - 1) * preview.per_page + 1 : 0, "1": Math.min(preview.page * preview.per_page, preview.total), "2": preview.total })}</span>
              {preview.pager.type !== "none" && preview.pages > 1 && <div className="flex items-center gap-2">
                <button type="button" className="rm-btn rm-btn-secondary" disabled={busy || preview.page <= 1} onClick={() => refreshPreview(draft.id, preview.page - 1, filterValues)}>{tr("Previous")}</button>
                <span>{tr("Page {0} of {1}", { "0": preview.page, "1": preview.pages })}</span>
                <button type="button" className="rm-btn rm-btn-secondary" disabled={busy || preview.page >= preview.pages} onClick={() => refreshPreview(draft.id, preview.page + 1, filterValues)}>{tr("Next")}</button>
              </div>}
            </div>}
          </section>
        </main> : <section className="rm-admin-card p-8 text-center text-rm-muted">
          <p>{tr("Select a saved view or create one to start building.")}</p>
        </section>}
      </div>
    </div>
  );
}
