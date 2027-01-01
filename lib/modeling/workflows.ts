import { getDb, now, withTransaction } from "../db";
import { parseJson } from "../shop/core";

export interface DcWorkflow {
  id: number;
  machine_name: string;
  label: string;
  initial_state: string;
  created_at: string;
  states: DcWorkflowState[];
  transitions: DcWorkflowTransition[];
}
export interface DcWorkflowState {
  id: number;
  workflow_id: number;
  state: string;
  label: string;
  weight: number;
  published: number;
}
export interface DcWorkflowTransition {
  id: number;
  workflow_id: number;
  from_state: string;
  to_state: string;
  label: string;
  weight: number;
  min_role: string;
}

function stateHydrate(row: any): DcWorkflowState {
  return { ...row, weight: Number(row.weight), published: Number(row.published) };
}
function transitionHydrate(row: any): DcWorkflowTransition {
  return { ...row, weight: Number(row.weight) };
}
const TRANSITION_ROLES = new Set(["contributor", "author", "editor", "administrator"]);
const MACHINE_RE = /^[a-z][a-z0-9_]*$/;
function assertMachineName(value: string, message: string): void {
  if (value.length > 64) throw new Error("The machine name is too long.");
  if (!MACHINE_RE.test(value)) throw new Error(message);
}
function assertWeight(value: unknown, message: string): number {
  const weight = Number(value ?? 0);
  if (!Number.isInteger(weight)) throw new Error(message);
  return weight;
}
function flagValue(value: unknown): number {
  return value === true || value === 1 || value === "1" || value === "true" ? 1 : 0;
}
function initialLabel(state: string): string {
  return state.charAt(0).toUpperCase() + state.slice(1).replace(/_/g, " ");
}
function assertId(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid workflow id.");
}
function assertTransitionRole(role: string): void {
  if (!TRANSITION_ROLES.has(role)) throw new Error("Invalid transition role.");
}
function workflowHydrate(row: any, states: DcWorkflowState[], transitions: DcWorkflowTransition[]): DcWorkflow {
  return { ...row, states, transitions };
}

export interface EffectiveWorkflowStateInput {
  revisionable: boolean;
  workingState?: string | null;
  liveStatus?: string | null;
  latestRevisionState?: string | null;
  rowState?: string | null;
  states: Array<Pick<DcWorkflowState, "state" | "published">>;
  initialState: string;
}

/** The same fallback order used by moderation and workflow-deletion checks. */
export function effectiveWorkflowState(input: EffectiveWorkflowStateInput): string {
  const explicit = input.revisionable ? input.workingState : input.rowState;
  if (explicit) return String(explicit);
  if (input.revisionable && (input.liveStatus === "publish" || input.liveStatus === "private")) {
    if (input.latestRevisionState) return String(input.latestRevisionState);
    return input.states.find((state) => state.published)?.state || input.initialState;
  }
  return input.initialState;
}

async function lockWorkflowRow(db: ReturnType<typeof getDb>, id: number): Promise<Record<string, any> | undefined> {
  return db.one("SELECT * FROM model_workflows WHERE id=$1 FOR UPDATE", id);
}

export async function getWorkflow(id: number): Promise<DcWorkflow | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = await getDb().one("SELECT * FROM model_workflows WHERE id=$1", id);
  if (!row) return null;
  const states = (await getDb().many("SELECT * FROM model_workflow_states WHERE workflow_id=$1 ORDER BY weight, id", id)).map(stateHydrate);
  const transitions = (await getDb().many("SELECT * FROM model_workflow_transitions WHERE workflow_id=$1 ORDER BY weight, id", id)).map(transitionHydrate);
  return workflowHydrate(row, states, transitions);
}

export async function listWorkflows(): Promise<DcWorkflow[]> {
  const rows = await getDb().many("SELECT * FROM model_workflows ORDER BY id");
  const out: DcWorkflow[] = [];
  for (const r of rows) {
    const states = (await getDb().many("SELECT * FROM model_workflow_states WHERE workflow_id=$1 ORDER BY weight, id", Number(r.id))).map(stateHydrate);
    const transitions = (await getDb().many("SELECT * FROM model_workflow_transitions WHERE workflow_id=$1 ORDER BY weight, id", Number(r.id))).map(transitionHydrate);
    out.push(workflowHydrate(r, states, transitions));
  }
  return out;
}

export async function createWorkflow(input: Record<string, any>): Promise<DcWorkflow> {
  return withTransaction(async () => {
    const db = getDb();
    const machine = String(input.machine_name || "").trim();
    assertMachineName(machine, "Use lowercase letters, numbers and underscores.");
    if (!input.label) throw new Error("A label is required.");
    const initial = String(input.initial_state || "draft").trim();
    assertMachineName(initial, "Invalid initial state.");
    const r = await db.execute(
      "INSERT INTO model_workflows (machine_name,label,initial_state,created_at) VALUES ($1,$2,$3,$4) RETURNING id",
      machine, String(input.label).trim(), initial, now(),
    );
    const id = Number(r.id);
    // Always seed at least one state so the workflow is valid.
    await db.execute(
      "INSERT INTO model_workflow_states (workflow_id,state,label,weight,published,created_at) VALUES ($1,$2,$3,$4,$5,$6)",
      id, initial, initialLabel(initial), 0, 0, now(),
    );
    return (await getWorkflow(id))!;
  });
}

export async function updateWorkflow(id: number, input: Record<string, any>): Promise<DcWorkflow> {
  assertId(id);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, id))) throw new Error("Workflow not found.");
    const existing = await getWorkflow(id);
    if (!existing) throw new Error("Workflow not found.");
    const sets: string[] = [];
    const vals: unknown[] = [];
    const push = (col: string, v: unknown) => { sets.push(`${col}=$${vals.length + 1}`); vals.push(v); };
    if (input.label !== undefined) {
      const label = String(input.label).trim();
      if (!label) throw new Error("A label is required.");
      push("label", label);
    }
    if (input.initial_state !== undefined) {
      const initial = String(input.initial_state);
      const state = await getDb().one("SELECT id FROM model_workflow_states WHERE workflow_id=$1 AND state=$2", id, initial);
      if (!state) throw new Error("Initial state does not exist in this workflow.");
      push("initial_state", initial);
    }
    if (!sets.length) return existing;
    vals.push(id);
    await getDb().execute(`UPDATE model_workflows SET ${sets.join(",")} WHERE id=$${vals.length}`, ...vals);
    return (await getWorkflow(id))!;
  });
}

export async function deleteWorkflow(id: number): Promise<void> {
  assertId(id);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, id))) return;
    const states = await db.many("SELECT state FROM model_workflow_states WHERE workflow_id=$1", id);
    for (const state of states) {
      if (await isWorkflowStateInUse(db, id, String(state.state))) throw new Error("This workflow has content in a moderated state and cannot be deleted.");
    }
    // Also cover malformed/legacy workflows whose effective fallback state is
    // not present in model_workflow_states.
    const assigned = await db.one(
      `SELECT 1 FROM model_entity_bundles b
         JOIN model_content_types ct ON ct.id=b.content_type_id
        WHERE ct.workflow_id=$1 LIMIT 1`,
      id,
    );
    if (assigned) throw new Error("This workflow has assigned content and cannot be deleted.");
    await db.execute("DELETE FROM model_workflow_transitions WHERE workflow_id=$1", id);
    await db.execute("DELETE FROM model_workflow_states WHERE workflow_id=$1", id);
    await db.execute("UPDATE model_content_types SET workflow_id=NULL WHERE workflow_id=$1", id);
    await db.execute("DELETE FROM model_workflows WHERE id=$1", id);
  });
}

export async function addState(workflowId: number, input: Record<string, any>): Promise<DcWorkflowState> {
  assertId(workflowId);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, workflowId))) throw new Error("Workflow not found.");
    const state = String(input.state || "").trim();
    assertMachineName(state, "Use lowercase letters, numbers and underscores.");
    if (!input.label) throw new Error("A label is required.");
    const weight = assertWeight(input.weight, "Invalid state weight.");
    const r = await db.execute(
      "INSERT INTO model_workflow_states (workflow_id,state,label,weight,published,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      workflowId, state, String(input.label).trim(), weight, flagValue(input.published), now(),
    );
    return stateHydrate(await db.one("SELECT * FROM model_workflow_states WHERE id=$1", Number(r.id)));
  });
}

export async function updateState(workflowId: number, stateId: number, input: Record<string, any>): Promise<DcWorkflowState> {
  assertId(workflowId);
  assertId(stateId);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, workflowId))) throw new Error("Workflow not found.");
    const row = await db.one("SELECT * FROM model_workflow_states WHERE id=$1 AND workflow_id=$2", stateId, workflowId);
    if (!row) throw new Error("State not found.");
    const sets: string[] = [];
    const vals: unknown[] = [];
    const push = (col: string, v: unknown) => { sets.push(`${col}=$${vals.length + 1}`); vals.push(v); };
    if (input.label !== undefined) {
      const label = String(input.label).trim();
      if (!label) throw new Error("A label is required.");
      push("label", label);
    }
    if (input.weight !== undefined) {
      push("weight", assertWeight(input.weight, "Invalid state weight."));
    }
    if (input.published !== undefined) push("published", flagValue(input.published));
    if (!sets.length) return stateHydrate(row);
    vals.push(stateId);
    await db.execute(`UPDATE model_workflow_states SET ${sets.join(",")} WHERE id=$${vals.length}`, ...vals);
    return stateHydrate(await db.one("SELECT * FROM model_workflow_states WHERE id=$1", stateId));
  });
}

export async function isWorkflowStateInUse(db: ReturnType<typeof getDb>, workflowId: number, state: string): Promise<boolean> {
  const inUse = await db.one(
    `WITH effective_states AS (
       SELECT p.id,
              COALESCE(
                (SELECT NULLIF(r.moderation_state,'') FROM revisions r
                  WHERE r.post_id=p.id AND r.is_working=1 ORDER BY r.id DESC LIMIT 1),
                CASE WHEN p.status IN ('publish','private') THEN
                  (SELECT NULLIF(r.moderation_state,'') FROM revisions r
                    WHERE r.post_id=p.id AND NULLIF(r.moderation_state,'') IS NOT NULL
                    ORDER BY r.id DESC LIMIT 1)
                END,
                CASE WHEN p.status IN ('publish','private') THEN
                  (SELECT s.state FROM model_workflow_states s
                    WHERE s.workflow_id=wf.id AND s.published=1 ORDER BY s.weight,s.id LIMIT 1)
                END,
                wf.initial_state
              ) AS state
         FROM posts p
         JOIN model_entity_bundles b ON b.entity_table='posts' AND b.entity_id=p.id
         JOIN model_content_types ct ON ct.id=b.content_type_id
         JOIN model_workflows wf ON wf.id=ct.workflow_id
        WHERE ct.workflow_id=$1
       UNION ALL
       SELECT p.id,
              COALESCE(NULLIF(p.moderation_state,''), wf.initial_state)
         FROM products p
         JOIN model_entity_bundles b ON b.entity_table='products' AND b.entity_id=p.id
         JOIN model_content_types ct ON ct.id=b.content_type_id
         JOIN model_workflows wf ON wf.id=ct.workflow_id
        WHERE ct.workflow_id=$1
     )
     SELECT 1 FROM effective_states WHERE state=$2
     UNION ALL
     SELECT 1 FROM revisions r
       JOIN model_entity_bundles b ON b.entity_table='posts' AND b.entity_id=r.post_id
       JOIN model_content_types ct ON ct.id=b.content_type_id
      WHERE ct.workflow_id=$1 AND NULLIF(r.moderation_state,'')=$2
     LIMIT 1`,
    workflowId, state,
  );
  return !!inUse;
}

export async function deleteState(workflowId: number, stateId: number): Promise<void> {
  assertId(workflowId);
  assertId(stateId);
  return withTransaction(async () => {
    const db = getDb();
    const workflow = await lockWorkflowRow(db, workflowId);
    if (!workflow) throw new Error("Workflow not found.");
    const row = await db.one("SELECT * FROM model_workflow_states WHERE id=$1 AND workflow_id=$2", stateId, workflowId);
    if (!row) throw new Error("State not found.");
    if (String(row.state) === String(workflow.initial_state)) throw new Error("The initial workflow state cannot be deleted.");
    if (await isWorkflowStateInUse(db, workflowId, String(row.state))) throw new Error("This state is in use and cannot be deleted.");
    await db.execute("DELETE FROM model_workflow_transitions WHERE workflow_id=$1 AND (from_state=$2 OR to_state=$3)", workflowId, String(row.state), String(row.state));
    await db.execute("DELETE FROM model_workflow_states WHERE id=$1", stateId);
  });
}

export async function addTransition(workflowId: number, input: Record<string, any>): Promise<DcWorkflowTransition> {
  assertId(workflowId);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, workflowId))) throw new Error("Workflow not found.");
    const from = String(input.from_state || "").trim();
    const to = String(input.to_state || "").trim();
    if (!from || !to) throw new Error("Both source and target states are required.");
    if (from === to) throw new Error("A transition must connect two different states.");
    const fromRow = await db.one("SELECT id FROM model_workflow_states WHERE workflow_id=$1 AND state=$2", workflowId, from);
    const toRow = await db.one("SELECT id FROM model_workflow_states WHERE workflow_id=$1 AND state=$2", workflowId, to);
    if (!fromRow || !toRow) throw new Error("Referenced state does not exist in this workflow.");
    const minRole = String(input.min_role || "editor");
    assertTransitionRole(minRole);
    const weight = assertWeight(input.weight, "Invalid transition weight.");
    const r = await db.execute(
      "INSERT INTO model_workflow_transitions (workflow_id,from_state,to_state,label,weight,min_role,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      workflowId, from, to, String(input.label || `${from} → ${to}`), weight,
      minRole, now(),
    );
    return transitionHydrate(await db.one("SELECT * FROM model_workflow_transitions WHERE id=$1", Number(r.id)));
  });
}

export async function updateTransition(workflowId: number, transitionId: number, input: Record<string, any>): Promise<DcWorkflowTransition> {
  assertId(workflowId);
  assertId(transitionId);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, workflowId))) throw new Error("Workflow not found.");
    const row = await db.one("SELECT * FROM model_workflow_transitions WHERE id=$1 AND workflow_id=$2", transitionId, workflowId);
    if (!row) throw new Error("Transition not found.");
    const sets: string[] = [];
    const vals: unknown[] = [];
    const push = (col: string, v: unknown) => { sets.push(`${col}=$${vals.length + 1}`); vals.push(v); };
    if (input.label !== undefined) {
      const label = String(input.label).trim();
      if (!label) throw new Error("A label is required.");
      push("label", label);
    }
    if (input.weight !== undefined) {
      push("weight", assertWeight(input.weight, "Invalid transition weight."));
    }
    if (input.min_role !== undefined) {
      const role = String(input.min_role);
      assertTransitionRole(role);
      push("min_role", role);
    }
    if (!sets.length) return transitionHydrate(row);
    vals.push(transitionId);
    await db.execute(`UPDATE model_workflow_transitions SET ${sets.join(",")} WHERE id=$${vals.length}`, ...vals);
    return transitionHydrate(await db.one("SELECT * FROM model_workflow_transitions WHERE id=$1", transitionId));
  });
}

export async function deleteTransition(workflowId: number, transitionId: number): Promise<void> {
  assertId(workflowId);
  assertId(transitionId);
  return withTransaction(async () => {
    const db = getDb();
    if (!(await lockWorkflowRow(db, workflowId))) return;
    await db.execute("DELETE FROM model_workflow_transitions WHERE id=$1 AND workflow_id=$2", transitionId, workflowId);
  });
}

export { parseJson };