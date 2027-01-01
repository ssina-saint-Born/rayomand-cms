"use client";
import { useI18n } from "@/components/LanguageProvider";
import { apiFetch } from "@/lib/client";
import { useEffect, useState, useCallback, useRef } from "react";

type Translate = (text: string, values?: Record<string, string | number>) => string;
interface Field {
  id: number;
  machine_name: string;
  label: string;
  description: string;
  field_type: string;
  cardinality: number;
  required: number;
}
interface ContentType {
  id: number;
  machine_name: string;
  label: string;
  description: string;
  base_type: string;
  entity_type: string;
  workflow_id: number | null;
  access: unknown;
  fields?: Field[];
}
interface Workflow { id: number; machine_name: string; label: string; }
interface FieldType { id: string; label: string; multiple: boolean; }
interface FieldList { items: Field[]; types: FieldType[]; }
interface ContentTypeInput {
  machine_name?: string;
  label: string;
  description: string;
  base_type: string;
  entity_type: string;
  workflow_id: number | null;
  access: Record<string, unknown>;
}
interface FieldInput {
  machine_name: string;
  label: string;
  description: string;
  field_type: string;
  cardinality: number;
  required: boolean;
}

const ACCESS_ROLES = new Set(["administrator", "editor", "author", "contributor", "subscriber", "customer"]);
const MACHINE_RE = /^[a-z][a-z0-9_]*$/;
const ACCESS_ROLE_KEYS = new Set(["view_roles", "edit_roles", "create_roles", "delete_roles"]);
const ACCESS_OWNER_KEYS = new Set(["owner", "owners", "owner_view", "owner_edit", "owner_delete"]);

function errorMessage(cause: unknown, tr: Translate): string {
  return cause instanceof Error ? cause.message : tr("Failed");
}

async function apiRequest<T>(url: string, tr: Translate, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(url, {
      method,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error(tr("Could not connect to the server."));
  }
  let data: any = null;
  try { data = await response.json(); } catch { /* An empty success response is valid. */ }
  if (!response.ok) {
    const key = typeof data?.message_key === "string" ? data.message_key : typeof data?.error === "string" ? data.error : "Request failed.";
    if (key.includes("model_content_types_machine_name_key")) throw new Error(tr("A content type with this machine name already exists."));
    if (key.includes("model_fields_content_type_id_machine_name_key")) throw new Error(tr("A field with this machine name already exists in this content type."));
    throw new Error(tr(key));
  }
  return data as T;
}

function validateAccessRoles(value: unknown, nested: boolean): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, rule]) => {
    if (ACCESS_ROLE_KEYS.has(key)) return Array.isArray(rule) && rule.every((role) => typeof role === "string" && ACCESS_ROLES.has(role));
    if (ACCESS_OWNER_KEYS.has(key)) return typeof rule === "boolean";
    if (key === "roles" && !nested) {
      if (Array.isArray(rule)) return rule.every((role) => typeof role === "string" && ACCESS_ROLES.has(role));
      return validateAccessRoles(rule, true);
    }
    return false;
  });
}

function parseAccessInput(text: string, tr: Translate): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text || "{}"); }
  catch { throw new Error(tr("Access rules must be valid JSON.")); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(tr("Access rules must be a JSON object."));
  if (!validateAccessRoles(value, false)) throw new Error(tr("Access rules contain unknown keys, invalid roles, or non-boolean owner flags."));
  return value as Record<string, unknown>;
}

export default function ContentTypesAdmin() {
  const { t: tr } = useI18n();
  const [items, setItems] = useState<ContentType[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [fieldTypes, setFieldTypes] = useState<FieldType[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<number | "new" | null>(null);
  const [addingFieldTo, setAddingFieldTo] = useState<number | null>(null);
  const [editingField, setEditingField] = useState<{ contentTypeId: number; field: Field } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [contentTypes, workflowList] = await Promise.all([
        apiRequest<ContentType[]>("/api/modeling/content-types", tr),
        apiRequest<Workflow[]>("/api/modeling/workflows", tr),
      ]);
      const fieldLists = await Promise.all(contentTypes.map((ct) =>
        apiRequest<FieldList>(`/api/modeling/content-types/${ct.id}/fields`, tr)));
      setItems(contentTypes.map((ct, index) => ({ ...ct, fields: fieldLists[index].items })));
      setWorkflows(workflowList);
      setFieldTypes(fieldLists[0]?.types || []);
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setLoading(false);
    }
  }, [tr]);
  useEffect(() => { void load(); }, [load]);

  async function saveContentType(input: ContentTypeInput) {
    setBusy(true);
    setError("");
    try {
      if (editor === "new") {
        await apiRequest<ContentType>("/api/modeling/content-types", tr, "POST", input);
        setNotice(tr("Content type created."));
      } else if (editor !== null) {
        await apiRequest<ContentType>(`/api/modeling/content-types/${editor}`, tr, "PATCH", input);
        setNotice(tr("Content type updated."));
      }
      setEditor(null);
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  async function removeContentType(ct: ContentType) {
    if (!window.confirm(tr("Delete content type “{0}”? Its fields and bundle assignments will also be removed.", { "0": ct.label }))) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/content-types/${ct.id}`, tr, "DELETE");
      setItems((current) => current.filter((item) => item.id !== ct.id));
      if (editor === ct.id) setEditor(null);
      if (addingFieldTo === ct.id) setAddingFieldTo(null);
      setNotice(tr("Content type deleted."));
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  async function saveField(contentTypeId: number, input: FieldInput) {
    setBusy(true);
    setError("");
    try {
      if (editingField) {
        const field = await apiRequest<Field>(`/api/modeling/fields/${editingField.field.id}`, tr, "PATCH", input);
        setItems((current) => current.map((ct) => ct.id === contentTypeId
          ? { ...ct, fields: (ct.fields || []).map((item) => item.id === field.id ? field : item) } : ct));
        setNotice(tr("Field updated."));
      } else {
        const field = await apiRequest<Field>(`/api/modeling/content-types/${contentTypeId}/fields`, tr, "POST", input);
        setItems((current) => current.map((ct) => ct.id === contentTypeId ? { ...ct, fields: [...(ct.fields || []), field] } : ct));
        setNotice(tr("Field created."));
      }
      setAddingFieldTo(null);
      setEditingField(null);
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  async function removeField(contentTypeId: number, field: Field) {
    if (!window.confirm(tr("Delete field “{0}”? Its stored values will be permanently removed.", { "0": field.label }))) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/fields/${field.id}`, tr, "DELETE");
      setItems((current) => current.map((ct) => ct.id === contentTypeId
        ? { ...ct, fields: (ct.fields || []).filter((item) => item.id !== field.id) } : ct));
      if (editingField?.field.id === field.id) setEditingField(null);
      setNotice(tr("Field deleted."));
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  const editing = editor !== null && editor !== "new" ? items.find((ct) => ct.id === editor) : undefined;

  return (
    <div className="p-6 max-w-5xl">
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <h1 className="text-xl font-bold">{tr("Content Types")}</h1>
        <button className="bg-blue-600 text-white rounded px-4 py-2 disabled:opacity-50" disabled={busy || loading} onClick={() => { setError(""); setNotice(""); setEditor("new"); setAddingFieldTo(null); setEditingField(null); }}>
          {tr("Add content type")}
        </button>
      </div>
      {error && <div className="text-red-600 mb-4" role="alert">{error}</div>}
      {notice && <div className="text-green-700 mb-4" role="status">{notice}</div>}
      {loading && <div className="text-gray-500 mb-4">{tr("Loading…")}</div>}

      {editor !== null && (
        <ContentTypeForm
          key={editor === "new" ? "new" : `edit-${editor}-${editing?.label || ""}`}
          initial={editing}
          workflows={workflows}
          busy={busy}
          onSave={saveContentType}
          onCancel={() => setEditor(null)}
        />
      )}

      {!loading && !items.length && !error && <p className="text-gray-500">{tr("No content types yet.")}</p>}
      <ul className="space-y-4">
        {items.map((ct) => (
          <li key={ct.id} className="border rounded p-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <div className="font-medium">{ct.label} <span className="text-gray-500 text-sm">({ct.machine_name})</span></div>
                {ct.description && <div className="text-sm text-gray-600 mt-1">{ct.description}</div>}
                <div className="text-sm text-gray-500 mt-1">
                  {tr("Entity: {0} · Base: {1} · Workflow: {2}", {
                    "0": tr(ct.entity_type), "1": tr(ct.base_type),
                    "2": workflows.find((wf) => wf.id === ct.workflow_id)?.label || tr("Unassigned"),
                  })}
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                <button className="text-blue-600 text-sm" disabled={busy} onClick={() => { setError(""); setNotice(""); setEditor(ct.id); setAddingFieldTo(null); setEditingField(null); }}>{tr("Edit")}</button>
                <button className="text-red-600 text-sm" disabled={busy} onClick={() => removeContentType(ct)}>{tr("Delete")}</button>
              </div>
            </div>

            <div className="mt-4 border-t pt-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 className="font-semibold text-sm">{tr("Fields")} ({(ct.fields || []).length})</h2>
                <button className="text-blue-600 text-sm" disabled={busy || !fieldTypes.length} onClick={() => { setError(""); setNotice(""); setAddingFieldTo(ct.id); setEditingField(null); }}>{tr("Add field")}</button>
              </div>
              {addingFieldTo === ct.id && (
                <FieldForm
                  key={`new-${ct.id}`}
                  types={fieldTypes}
                  busy={busy}
                  onSave={(input) => saveField(ct.id, input)}
                  onCancel={() => setAddingFieldTo(null)}
                />
              )}
              {editingField?.contentTypeId === ct.id && (
                <FieldForm
                  key={`edit-${editingField.field.id}`}
                  initial={editingField.field}
                  types={fieldTypes}
                  busy={busy}
                  onSave={(input) => saveField(ct.id, input)}
                  onCancel={() => setEditingField(null)}
                />
              )}
              {(ct.fields || []).length === 0 && <p className="text-sm text-gray-500">{tr("No fields yet.")}</p>}
              <ul className="space-y-2">
                {(ct.fields || []).map((field) => (
                  <li key={field.id} className="bg-gray-50 rounded px-3 py-2 flex items-center justify-between gap-3 flex-wrap">
                    <div className="text-sm">
                      <span className="font-medium">{field.label}</span> <span className="text-gray-500">({field.machine_name})</span>
                      <div className="text-gray-500">
                        {tr(fieldTypes.find((type) => type.id === field.field_type)?.label || field.field_type)} · {field.cardinality === -1 ? tr("Unlimited values") : tr("Cardinality: {0}", { "0": field.cardinality })} · {field.required ? tr("Required") : tr("Optional")}
                      </div>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <button className="text-blue-600 text-xs" disabled={busy} onClick={() => { setError(""); setNotice(""); setEditingField({ contentTypeId: ct.id, field }); setAddingFieldTo(null); }}>{tr("Edit")}</button>
                      <button className="text-red-600 text-xs" disabled={busy} onClick={() => removeField(ct.id, field)}>{tr("Delete")}</button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ContentTypeForm({ initial, workflows, busy, onSave, onCancel }: {
  initial?: ContentType;
  workflows: Workflow[];
  busy: boolean;
  onSave: (input: ContentTypeInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { t: tr } = useI18n();
  const [label, setLabel] = useState(initial?.label || "");
  const [machine, setMachine] = useState(initial?.machine_name || "");
  const [description, setDescription] = useState(initial?.description || "");
  const [baseType, setBaseType] = useState(initial?.base_type || "custom");
  const [entityType, setEntityType] = useState(initial?.entity_type || "custom");
  const [workflowId, setWorkflowId] = useState(initial?.workflow_id?.toString() || "");
  const [access, setAccess] = useState(JSON.stringify(initial?.access ?? {}, null, 2));
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLDivElement | null>(null);
  const machineInvalid = !initial && machine.trim().length > 0 && !MACHINE_RE.test(machine.trim());

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (!label.trim()) { setError(tr("A label is required.")); return; }
    if (!initial && !MACHINE_RE.test(machine.trim())) { setError(tr("Use lowercase letters, numbers and underscores.")); return; }
    try {
      await onSave({
        ...(!initial ? { machine_name: machine.trim() } : {}),
        label: label.trim(), description, base_type: baseType, entity_type: entityType,
        workflow_id: workflowId ? Number(workflowId) : null,
        access: parseAccessInput(access, tr),
      });
    } catch (cause) {
      setError(errorMessage(cause, tr));
    }
  }

  return (
    <form className="border rounded p-4 mb-6 space-y-3" onSubmit={submit}>
      <h2 className="font-semibold">{initial ? tr("Edit content type") : tr("New content type")}</h2>
      {error && <div ref={errorRef} className="text-red-600 text-sm" role="alert">{error}</div>}
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm space-y-1 block">{tr("Label")}
          <input className="border rounded px-3 py-2 w-full" value={label} onChange={(event) => setLabel(event.target.value)} required maxLength={160} />
        </label>
        <label className="text-sm space-y-1 block">{tr("Machine name (lowercase_underscore)")}
          <input
            className="border rounded px-3 py-2 w-full bg-gray-50"
            value={machine}
            onChange={(event) => setMachine(event.target.value.toLowerCase())}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            dir="ltr"
            aria-invalid={machineInvalid || undefined}
            aria-describedby={machineInvalid ? "machine-name-error" : undefined}
            required={!initial}
            readOnly={!!initial}
          />
          {machineInvalid && <span id="machine-name-error" className="block text-red-600 text-xs" role="alert">{tr("Use lowercase letters, numbers and underscores.")}</span>}
        </label>
        <label className="text-sm space-y-1 block">{tr("Description")}
          <textarea className="border rounded px-3 py-2 w-full" value={description} onChange={(event) => setDescription(event.target.value)} rows={2} />
        </label>
        <label className="text-sm space-y-1 block">{tr("Workflow")}
          <select className="border rounded px-3 py-2 w-full" value={workflowId} onChange={(event) => setWorkflowId(event.target.value)}>
            <option value="">{tr("Unassigned")}</option>
            {workflows.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.label}</option>)}
          </select>
        </label>
        <label className="text-sm space-y-1 block">{tr("Base type")}
          <select className="border rounded px-3 py-2 w-full" value={baseType} onChange={(event) => setBaseType(event.target.value)}>
            {["custom", "post", "page"].map((type) => <option key={type} value={type}>{tr(type.charAt(0).toUpperCase() + type.slice(1))}</option>)}
          </select>
        </label>
        <label className="text-sm space-y-1 block">{tr("Entity type")}
          <select className="border rounded px-3 py-2 w-full" value={entityType} onChange={(event) => setEntityType(event.target.value)}>
            {["custom", "post", "page", "product", "media"].map((type) => <option key={type} value={type}>{tr(type.charAt(0).toUpperCase() + type.slice(1))}</option>)}
          </select>
        </label>
      </div>
      <label className="text-sm space-y-1 block">{tr("Access rules (JSON)")}
        <textarea className="border rounded px-3 py-2 w-full font-mono text-xs" dir="ltr" rows={6} value={access} onChange={(event) => setAccess(event.target.value)} aria-describedby="access-rules-help" />
        <span id="access-rules-help" className="block text-gray-500 text-xs">{tr("Use a JSON object with view_roles, edit_roles, create_roles, delete_roles arrays and owner_view, owner_edit, owner_delete booleans. {} keeps the default manager and owner permissions; invalid rules block non-manager access.")}</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="bg-blue-600 text-white rounded px-4 py-2 disabled:opacity-50" disabled={busy}>{tr("Save")}</button>
        <button type="button" className="border rounded px-4 py-2" disabled={busy} onClick={onCancel}>{tr("Cancel")}</button>
      </div>
      {error && <p className="text-red-600 text-sm" role="alert">{error}</p>}
    </form>
  );
}

function FieldForm({ initial, types, busy, onSave, onCancel }: {
  initial?: Field;
  types: FieldType[];
  busy: boolean;
  onSave: (input: FieldInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { t: tr } = useI18n();
  const [machine, setMachine] = useState(initial?.machine_name || "");
  const [label, setLabel] = useState(initial?.label || "");
  const [description, setDescription] = useState(initial?.description || "");
  const [fieldType, setFieldType] = useState(initial?.field_type || types[0]?.id || "text");
  const [cardinality, setCardinality] = useState(String(initial?.cardinality ?? 1));
  const [required, setRequired] = useState(!!initial?.required);
  const [error, setError] = useState("");
  const single = types.find((type) => type.id === fieldType)?.multiple === false;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (!/^[a-z][a-z0-9_]*$/.test(machine.trim())) { setError(tr("Use lowercase letters, numbers and underscores.")); return; }
    if (!label.trim()) { setError(tr("A label is required.")); return; }
    const count = Number(cardinality);
    if (!Number.isInteger(count) || (count !== -1 && count < 1)) { setError(tr("Cardinality must be -1 or a positive whole number.")); return; }
    if (single && count !== 1) { setError(tr("Boolean fields support one value.")); return; }
    try {
      await onSave({ machine_name: machine.trim(), label: label.trim(), description, field_type: fieldType, cardinality: count, required });
    } catch (cause) {
      setError(errorMessage(cause, tr));
    }
  }

  return (
    <form className="border rounded p-3 mb-3 space-y-3" onSubmit={submit}>
      <h3 className="font-semibold text-sm">{initial ? tr("Edit field") : tr("New field")}</h3>
      {error && <div className="text-red-600 text-sm" role="alert">{error}</div>}
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm space-y-1 block">{tr("Label")}
          <input className="border rounded px-3 py-2 w-full" value={label} onChange={(event) => setLabel(event.target.value)} required />
        </label>
        <label className="text-sm space-y-1 block">{tr("Machine name (lowercase_underscore)")}
          <input className="border rounded px-3 py-2 w-full" value={machine} onChange={(event) => setMachine(event.target.value)} required />
        </label>
        <label className="text-sm space-y-1 block">{tr("Description")}
          <input className="border rounded px-3 py-2 w-full" value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <label className="text-sm space-y-1 block">{tr("Field type")}
          <select className="border rounded px-3 py-2 w-full" value={fieldType} disabled={!!initial} onChange={(event) => { setFieldType(event.target.value); if (types.find((type) => type.id === event.target.value)?.multiple === false) setCardinality("1"); }}>
            {types.map((type) => <option key={type.id} value={type.id}>{tr(type.label)}</option>)}
          </select>
          {initial && <span className="block text-gray-500 text-xs">{tr("Field type cannot be changed after creation.")}</span>}
        </label>
        <label className="text-sm space-y-1 block">{tr("Cardinality")}
          <input className="border rounded px-3 py-2 w-full" type="number" min={-1} step={1} value={cardinality} disabled={single} onChange={(event) => setCardinality(event.target.value)} required />
          <span className="block text-gray-500 text-xs">{tr("-1 = unlimited values")}</span>
        </label>
        <label className="text-sm flex items-center gap-2 mt-5"><input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} /> {tr("Required")}</label>
      </div>
      <div className="flex gap-2">
        <button className="bg-blue-600 text-white rounded px-3 py-2 text-sm disabled:opacity-50" disabled={busy}>{tr("Save")}</button>
        <button type="button" className="border rounded px-3 py-2 text-sm" disabled={busy} onClick={onCancel}>{tr("Cancel")}</button>
      </div>
    </form>
  );
}
