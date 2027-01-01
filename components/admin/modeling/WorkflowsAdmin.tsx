"use client";
import { useI18n } from "@/components/LanguageProvider";
import { apiFetch } from "@/lib/client";
import { useEffect, useState, useCallback, useRef } from "react";

const MACHINE_RE = /^[a-z][a-z0-9_]*$/;

type Translate = (text: string, values?: Record<string, string | number>) => string;
interface State { id: number; state: string; label: string; published: number; }
interface Transition { id: number; from_state: string; to_state: string; min_role: string; label: string; }
interface Workflow { id: number; machine_name: string; label: string; initial_state: string; states?: State[]; transitions?: Transition[]; }
interface ContentType { id: number; machine_name: string; label: string; entity_type: string; workflow_id: number | null; }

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
  try { data = await response.json(); } catch { /* Empty success responses are valid. */ }
  if (!response.ok) {
    const key = typeof data?.message_key === "string" ? data.message_key : typeof data?.error === "string" ? data.error : "Request failed.";
    if (key.includes("model_workflows_machine_name_key")) throw new Error(tr("A workflow with this machine name already exists."));
    if (key.includes("model_workflow_states_workflow_id_state_key")) throw new Error(tr("This state already exists in the workflow."));
    if (key.includes("model_workflow_transitions_workflow_id_from_state_to_state_key")) throw new Error(tr("This transition already exists in the workflow."));
    throw new Error(tr(key));
  }
  return data as T;
}

export default function WorkflowsAdmin() {
  const { t: tr } = useI18n();
  const [items, setItems] = useState<Workflow[]>([]);
  const [contentTypes, setContentTypes] = useState<ContentType[]>([]);
  const [label, setLabel] = useState("");
  const [machine, setMachine] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const errorRef = useRef<HTMLDivElement | null>(null);
  const machineInvalid = machine.trim().length > 0 && !MACHINE_RE.test(machine.trim());

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [workflows, types] = await Promise.all([
        apiRequest<Workflow[]>("/api/modeling/workflows", tr),
        apiRequest<ContentType[]>("/api/modeling/content-types", tr),
      ]);
      setItems(workflows);
      setContentTypes(types);
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setLoading(false);
    }
  }, [tr]);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    if (!label.trim() || !machine.trim()) { setError(tr("A label and machine name are required.")); return; }
    setBusy(true);
    setError("");
    try {
      await apiRequest<Workflow>("/api/modeling/workflows", tr, "POST", { machine_name: machine.trim(), label: label.trim() });
      setLabel(""); setMachine("");
      setNotice(tr("Workflow created."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  async function addState(wf: Workflow, state: string, published: boolean) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/workflows/${wf.id}/states`, tr, "POST", { state, label: state, published });
      setNotice(tr("State added."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  async function addTransition(wf: Workflow, from: string, to: string, minRole: string) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/workflows/${wf.id}/transitions`, tr, "POST", {
        from_state: from, to_state: to, label: `${from} → ${to}`, min_role: minRole,
      });
      setNotice(tr("Transition added."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  async function updateTransition(wf: Workflow, id: number, transitionLabel: string, minRole: string) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/workflows/${wf.id}/transitions/${id}`, tr, "PATCH", { label: transitionLabel, min_role: minRole });
      setNotice(tr("Transition updated."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  async function removeTransition(wf: Workflow, transition: Transition) {
    if (!window.confirm(tr("Delete transition “{0}”?", { "0": transition.label }))) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/workflows/${wf.id}/transitions/${transition.id}`, tr, "DELETE");
      setNotice(tr("Transition deleted."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  async function assignWorkflow(contentTypeId: number, workflowId: number | null) {
    const updated = await apiRequest<ContentType>(`/api/modeling/content-types/${contentTypeId}`, tr, "PATCH", { workflow_id: workflowId });
    setContentTypes((current) => current.map((ct) => ct.id === contentTypeId ? updated : ct));
    setNotice(workflowId ? tr("Workflow assigned.") : tr("Workflow unassigned."));
  }

  async function updateWorkflow(wf: Workflow, nextLabel: string, nextInitialState: string) {
    if (!nextLabel.trim()) { setError(tr("A label is required.")); return; }
    setBusy(true);
    setError("");
    try {
      await apiRequest<Workflow>(`/api/modeling/workflows/${wf.id}`, tr, "PUT", { label: nextLabel.trim(), initial_state: nextInitialState });
      setNotice(tr("Workflow updated."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  async function removeWorkflow(wf: Workflow) {
    if (!window.confirm(tr("Delete workflow “{0}”?", { "0": wf.label }))) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/modeling/workflows/${wf.id}`, tr, "DELETE");
      setNotice(tr("Workflow deleted."));
      await load();
    } catch (cause) {
      setError(errorMessage(cause, tr));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-6 max-w-5xl">
      <h1 className="text-xl font-bold mb-4">{tr("Workflows")}</h1>
      <div className="flex gap-2 mb-6 flex-wrap">
        <input className="border rounded px-3 py-2" placeholder={tr("Label")} value={label} onChange={(event) => setLabel(event.target.value)} required />
        <input
          className="border rounded px-3 py-2"
          placeholder={tr("Machine name")}
          value={machine}
          onChange={(event) => setMachine(event.target.value.toLowerCase())}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          dir="ltr"
          pattern="[a-z][a-z0-9_]*"
          maxLength={64}
          aria-invalid={machineInvalid || undefined}
          required
        />
        <button className="bg-blue-600 text-white rounded px-4 py-2 disabled:opacity-50" disabled={busy || loading} onClick={create}>{tr("Create")}</button>
      </div>
      {error && <div ref={errorRef} className="text-red-600 mb-4" role="alert">{error}</div>}
      {notice && <div className="text-green-700 mb-4" role="status">{notice}</div>}
      {loading && <div className="text-gray-500 mb-4">{tr("Loading…")}</div>}

      <section className="border rounded p-4 mb-6">
        <h2 className="font-semibold mb-1">{tr("Content type assignments")}</h2>
        <p className="text-sm text-gray-500 mb-3">{tr("Choose a workflow for each content type, or leave it unassigned.")}</p>
        {!loading && !contentTypes.length && <p className="text-sm text-gray-500">{tr("No content types yet.")}</p>}
        <ul className="space-y-2">
          {contentTypes.map((ct) => (
            <AssignmentRow key={ct.id} contentType={ct} workflows={items} busy={busy || loading} onSave={assignWorkflow} />
          ))}
        </ul>
      </section>

      {!loading && !items.length && !error && <p className="text-gray-500">{tr("No workflows yet.")}</p>}
      <ul className="space-y-4">
        {items.map((wf) => (
          <li key={wf.id} className="border rounded p-4">
            <WorkflowHeader
              wf={wf}
              busy={busy || loading}
              onSave={(nextLabel, nextInitialState) => updateWorkflow(wf, nextLabel, nextInitialState)}
              onRemove={() => removeWorkflow(wf)}
            />
            <div className="mt-2 flex gap-2 flex-wrap items-center">
              <span className="text-sm text-gray-600">{tr("States:")}</span>
              {wf.states?.map((state) => (
                <span key={state.id} className={`text-xs px-2 py-1 rounded ${state.published ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-700"}`}>
                  {state.label}
                </span>
              ))}
              <AddStateForm wf={wf} busy={busy || loading} onAdd={addState} />
            </div>
            <div className="mt-3 border-t pt-3">
              <div className="text-sm font-semibold mb-2">{tr("Transitions:")}</div>
              <div className="space-y-1">
                {(wf.transitions || []).map((transition) => (
                  <TransitionRow key={transition.id} transition={transition} busy={busy || loading} onSave={(transitionLabel, role) => updateTransition(wf, transition.id, transitionLabel, role)} onRemove={() => removeTransition(wf, transition)} />
                ))}
              </div>
              <AddTransitionForm wf={wf} busy={busy || loading} onAdd={addTransition} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function WorkflowHeader({ wf, busy, onSave, onRemove }: {
  wf: Workflow;
  busy: boolean;
  onSave: (label: string, initialState: string) => Promise<void>;
  onRemove: () => void;
}) {
  const { t: tr } = useI18n();
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(wf.label);
  const [initialState, setInitialState] = useState(wf.initial_state);
  if (!editing) {
    return (
      <div className="flex items-center justify-between gap-2">
        <div className="font-medium">{wf.label} <span className="text-gray-500 text-sm">({wf.machine_name})</span></div>
        <span className="flex gap-2 shrink-0">
          <button className="text-blue-600 text-xs disabled:opacity-50" disabled={busy} onClick={() => { setLabel(wf.label); setInitialState(wf.initial_state); setEditing(true); }}>{tr("Edit workflow")}</button>
          <button className="text-red-600 text-xs disabled:opacity-50" disabled={busy} onClick={onRemove}>{tr("Delete workflow")}</button>
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <input className="border rounded px-2 py-1 text-sm" aria-label={tr("Label")} value={label} onChange={(event) => setLabel(event.target.value)} />
      <select className="border rounded px-2 py-1 text-sm" aria-label={tr("Initial state")} value={initialState} onChange={(event) => setInitialState(event.target.value)}>
        {(wf.states || []).map((state) => <option key={state.id} value={state.state}>{state.label}</option>)}
      </select>
      <button className="bg-blue-600 text-white rounded px-2 py-1 text-xs disabled:opacity-50" disabled={busy || !label.trim()} onClick={async () => {
        if (!label.trim()) return;
        try { await onSave(label, initialState); setEditing(false); }
        catch { /* The parent displays the API error and keeps this form open. */ }
      }}>{tr("Save")}</button>
      <button className="text-gray-600 text-xs" disabled={busy} onClick={() => setEditing(false)}>{tr("Cancel")}</button>
    </div>
  );
}

function AssignmentRow({ contentType, workflows, busy, onSave }: {
  contentType: ContentType;
  workflows: Workflow[];
  busy: boolean;
  onSave: (contentTypeId: number, workflowId: number | null) => Promise<void>;
}) {
  const { t: tr } = useI18n();
  const [workflowId, setWorkflowId] = useState(contentType.workflow_id?.toString() || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selected = workflowId ? Number(workflowId) : null;
  const dirty = selected !== contentType.workflow_id;

  async function save(next: number | null) {
    setSaving(true);
    setError("");
    try {
      await onSave(contentType.id, next);
      setWorkflowId(next?.toString() || "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Failed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="bg-gray-50 rounded px-3 py-2">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="text-sm min-w-48 flex-1">
          <span className="font-medium">{contentType.label}</span> <span className="text-gray-500">({contentType.machine_name})</span>
        </div>
        <select className="border rounded px-2 py-1 text-sm bg-white" value={workflowId} disabled={busy || saving} onChange={(event) => setWorkflowId(event.target.value)} aria-label={tr("Workflow for {0}", { "0": contentType.label })}>
          <option value="">{tr("Unassigned")}</option>
          {workflows.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.label}</option>)}
        </select>
        <button className="bg-blue-600 text-white rounded px-3 py-1 text-xs disabled:opacity-50" disabled={busy || saving || !dirty} onClick={() => save(selected)}>{tr("Save assignment")}</button>
        <button className="text-red-600 text-xs disabled:opacity-50" disabled={busy || saving || contentType.workflow_id == null} onClick={() => save(null)}>{tr("Unassign")}</button>
      </div>
      {error && <div className="text-red-600 text-xs mt-1" role="alert">{error}</div>}
    </li>
  );
}

function TransitionRow({ transition, busy, onSave, onRemove }: {
  transition: Transition;
  busy: boolean;
  onSave: (label: string, role: string) => Promise<void>;
  onRemove: () => void;
}) {
  const { t: tr } = useI18n();
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(transition.label);
  const [role, setRole] = useState(transition.min_role);
  if (!editing) {
    return (
      <div className="flex items-center justify-between gap-2 text-sm bg-gray-50 rounded px-2 py-1">
        <span>{transition.label} <span className="text-gray-500">({transition.min_role})</span></span>
        <span className="flex gap-2 shrink-0">
          <button className="text-blue-600 text-xs" disabled={busy} onClick={() => setEditing(true)}>{tr("Edit")}</button>
          <button className="text-red-600 text-xs" disabled={busy} onClick={onRemove}>{tr("Remove")}</button>
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 flex-wrap bg-gray-50 rounded px-2 py-2">
      <input className="border rounded px-2 py-1 text-sm" value={label} onChange={(event) => setLabel(event.target.value)} />
      <select className="border rounded px-2 py-1 text-sm" value={role} onChange={(event) => setRole(event.target.value)}>
        {["contributor", "author", "editor", "administrator"].map((item) => <option key={item} value={item}>{tr(item)}</option>)}
      </select>
      <button className="bg-blue-600 text-white rounded px-2 py-1 text-xs disabled:opacity-50" disabled={busy || !label.trim()} onClick={async () => {
        if (!label.trim()) return;
        try { await onSave(label.trim(), role); setEditing(false); }
        catch { /* The parent displays the API error and keeps this form open. */ }
      }}>{tr("Save")}</button>
      <button className="text-gray-600 text-xs" disabled={busy} onClick={() => setEditing(false)}>{tr("Cancel")}</button>
    </div>
  );
}

function AddStateForm({ wf, busy, onAdd }: { wf: Workflow; busy: boolean; onAdd: (wf: Workflow, state: string, published: boolean) => Promise<void> }) {
  const { t: tr } = useI18n();
  const [state, setState] = useState("");
  const [published, setPublished] = useState(false);
  const stateInvalid = state.trim().length > 0 && !MACHINE_RE.test(state.trim());
  return (
    <div className="flex gap-1 items-center ml-2">
      <input
        className="border rounded px-2 py-1 text-sm w-32"
        placeholder={tr("State machine name")}
        value={state}
        onChange={(event) => setState(event.target.value.toLowerCase())}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        dir="ltr"
        pattern="[a-z][a-z0-9_]*"
        maxLength={64}
        aria-invalid={stateInvalid || undefined}
      />
      <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={published} onChange={(event) => setPublished(event.target.checked)} /> {tr("published")}</label>
      <button className="bg-gray-700 text-white rounded px-2 py-1 text-xs disabled:opacity-50" disabled={busy || !state.trim()} onClick={async () => {
        if (!state.trim()) return;
        try { await onAdd(wf, state.trim(), published); setState(""); setPublished(false); }
        catch { /* The parent displays the API error. */ }
      }}>{tr("+State")}</button>
    </div>
  );
}

function AddTransitionForm({ wf, busy, onAdd }: { wf: Workflow; busy: boolean; onAdd: (wf: Workflow, from: string, to: string, minRole: string) => Promise<void> }) {
  const { t: tr } = useI18n();
  const states = wf.states || [];
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [minRole, setMinRole] = useState("editor");
  return (
    <div className="flex gap-2 flex-wrap items-center mt-2">
      <select className="border rounded px-2 py-1 text-sm" value={from} onChange={(event) => setFrom(event.target.value)}>
        <option value="">{tr("Source state")}</option>
        {states.map((state) => <option key={state.id} value={state.state}>{state.label}</option>)}
      </select>
      <select className="border rounded px-2 py-1 text-sm" value={to} onChange={(event) => setTo(event.target.value)}>
        <option value="">{tr("Target state")}</option>
        {states.map((state) => <option key={state.id} value={state.state}>{state.label}</option>)}
      </select>
      <select className="border rounded px-2 py-1 text-sm" value={minRole} onChange={(event) => setMinRole(event.target.value)}>
        {["contributor", "author", "editor", "administrator"].map((role) => <option key={role} value={role}>{tr(role)}</option>)}
      </select>
      <button className="bg-gray-700 text-white rounded px-2 py-1 text-xs disabled:opacity-50" disabled={busy || !from || !to} onClick={async () => {
        if (!from || !to) return;
        try { await onAdd(wf, from, to, minRole); setFrom(""); setTo(""); }
        catch { /* The parent displays the API error. */ }
      }}>{tr("+Transition")}</button>
    </div>
  );
}
