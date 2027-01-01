import { getDb, now, withTransaction } from "../db";
import { getContentType } from "./contentTypes";
import { effectiveWorkflowState, getWorkflow, DcWorkflow, DcWorkflowTransition } from "./workflows";
import { canPublish, canManage } from "../auth";
import type { Block, User } from "../types";
import { EntityAdapter, adapterFor, adapterForTable, adapterForEntity } from "./entities";
import { entityTypeForTable, EntityTypeDef } from "./entityTypes";
import { canAccessEntity, canTransition, canViewEntity, getEntityAccessContext, parseAccessRules } from "./access";

export interface ModerationWorkingRevision {
  id: number;
  title: string;
  content: Block[];
  excerpt: string;
  snapshot: Record<string, unknown>;
}

export interface ModerationView {
  entityTable: string;
  entityId: number;
  workflow: DcWorkflow;
  currentState: string;
  publishedState: boolean;
  validTransitions: Array<DcWorkflowTransition & { allowed: boolean }>;
  pendingRevisions: number;
  liveTitle: string;
  liveContent: Block[];
  liveExcerpt: string;
  livePublishedAt: string | null;
  workingRevision: ModerationWorkingRevision | null;
}

function parseBlocks(raw: unknown): Block[] {
  if (Array.isArray(raw)) return raw as Block[];
  if (typeof raw !== "string") return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value as Block[] : [];
  }
  catch {
    return [];
  }
}

function parseSnapshot(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string") return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }
  catch {
    return {};
  }
}

/** Shape a stored working revision for authorized preview/editor consumers. */
export function moderationWorkingRevision(row: Record<string, unknown> | null | undefined): ModerationWorkingRevision | null {
  if (!row) return null;
  const snapshot = parseSnapshot(row.snapshot);
  return {
    id: Number(row.id),
    title: String(row.title ?? ""),
    content: Array.isArray(snapshot.content) ? snapshot.content as Block[] : parseBlocks(row.content),
    excerpt: String(row.excerpt ?? ""),
    snapshot,
  };
}

export async function getWorkflowForEntity(
  entityTable: string,
  entityId: number,
  contentTypeId: number | null,
): Promise<DcWorkflow | null> {
  const et = entityTypeForTable(entityTable);
  if (!et.moderateable) return null;
  if (contentTypeId == null) {
    const rec = await getDb().one("SELECT content_type_id FROM model_entity_bundles WHERE entity_table=$1 AND entity_id=$2", entityTable, entityId);
    contentTypeId = rec ? Number(rec.content_type_id) : null;
  }
  if (contentTypeId == null) return null;
  const ct = await getContentType(contentTypeId);
  if (!ct || ct.workflow_id == null) return null;
  return getWorkflow(ct.workflow_id);
}

async function currentState(et: EntityTypeDef, id: number, wf: DcWorkflow): Promise<string> {
  const db = getDb();
  if (et.revisionable) {
    const working = await db.one("SELECT moderation_state FROM revisions WHERE post_id=$1 AND is_working=1 ORDER BY id DESC LIMIT 1", id);
    const live = await db.one("SELECT status FROM posts WHERE id=$1", id);
    const latest = live && (live.status === "publish" || live.status === "private")
      ? await db.one("SELECT moderation_state FROM revisions WHERE post_id=$1 AND NULLIF(moderation_state,'') IS NOT NULL ORDER BY id DESC LIMIT 1", id)
      : null;
    return effectiveWorkflowState({
      revisionable: true,
      workingState: working?.moderation_state ?? null,
      liveStatus: live?.status ?? null,
      latestRevisionState: latest?.moderation_state ?? null,
      states: wf.states,
      initialState: wf.initial_state,
    });
  }
  const row = await db.one(`SELECT moderation_state FROM ${et.table} WHERE ${et.idKey}=$1`, id);
  return effectiveWorkflowState({
    revisionable: false,
    rowState: row?.moderation_state ?? null,
    states: wf.states,
    initialState: wf.initial_state,
  });
}

async function entityAccessRow(table: string, id: number, lock = false): Promise<Record<string, any> | null> {
  const et = entityTypeForTable(table);
  if (!et.table) return null;
  return getDb().one(`SELECT * FROM ${et.table} WHERE ${et.idKey}=$1${lock ? " FOR UPDATE" : ""}`, id);
}

export async function moderationView(
  entityTable: string,
  entityId: number,
  contentTypeId: number | null,
  user: User | null,
): Promise<ModerationView | null> {
  const wf = await getWorkflowForEntity(entityTable, entityId, contentTypeId);
  if (!wf) return null;
  const et = entityTypeForTable(entityTable);
  if (!et.moderateable) return null;
  const db = getDb();
  const context = await getEntityAccessContext(entityTable, entityId, contentTypeId);
  const row = context.row;
  if (!row || !user || context.bundleMismatch) return null;
  if (!canAccessEntity(user, "view", { access: context.contentType?.access, ownerUserId: context.ownerUserId, exists: true })) return null;
  const state = await currentState(et, entityId, wf);
  const stateObj = wf.states.find((s) => s.state === state);
  const workingRevision = et.revisionable
    ? moderationWorkingRevision(await db.one("SELECT * FROM revisions WHERE post_id=$1 AND is_working=1 ORDER BY id DESC LIMIT 1", entityId))
    : null;
  const pendingRevisions = et.revisionable
    ? Number(((await db.one("SELECT COUNT(*) AS c FROM revisions WHERE post_id=$1 AND is_working=1", entityId)) as any).c || 0)
    : 0;
  const publishedState = !!stateObj && !!stateObj.published;
  const transitions = wf.transitions
    .filter((t) => t.from_state === state)
    .sort((a, b) => a.weight - b.weight)
    .map((t) => {
      const destination = wf.states.find((s) => s.state === t.to_state);
      const allowed = canTransition({
        user,
        minRole: t.min_role,
        entityOwnerUserId: context.ownerUserId,
        entityAccess: context.contentType?.access,
        entityExists: true,
        destinationPublished: !!destination?.published,
      });
      return { ...t, allowed };
    });
  return {
    entityTable,
    entityId,
    workflow: wf,
    currentState: state,
    publishedState,
    validTransitions: transitions,
    pendingRevisions,
    liveTitle: String(row[et.labelKey] || ""),
    liveContent: et.revisionable ? parseBlocks(row.content) : [],
    liveExcerpt: et.revisionable ? String(row.excerpt || "") : "",
    livePublishedAt: row.published_at ? String(row.published_at) : null,
    workingRevision,
  };
}

export interface TransitionResult {
  applied: boolean;
  state: string;
  locale?: string;
  message?: string;
}

export async function saveWorkingRevision(
  entityTable: string,
  entityId: number,
  data: { title?: string; content?: unknown; excerpt?: string; moderationState: string; authorId: number; snapshot?: Record<string, unknown> },
): Promise<number | null> {
  const et = entityTypeForTable(entityTable);
  const adapter = adapterFor(et);
  return adapter.snapshotWorkingRevision(entityId, data);
}

export async function applyTransition(
  entityTable: string,
  entityId: number,
  transitionId: number,
  user: User,
  revisionId?: number,
): Promise<TransitionResult> {
  return withTransaction(async () => {
    const db = getDb();
    const et = entityTypeForTable(entityTable);
    if (!et.moderateable) throw new Error("This entity type cannot be moderated.");
    const row = await entityAccessRow(entityTable, entityId, true);
    if (!row) throw new Error("Entity not found.");
    const context = await getEntityAccessContext(entityTable, entityId);
    if (!context.row || context.bundleMismatch) throw new Error("Entity not found.");
    const workflowId = context.contentType?.workflow_id == null ? null : Number(context.contentType.workflow_id);
    if (workflowId == null || !Number.isSafeInteger(workflowId) || workflowId <= 0) throw new Error("This entity is not moderated.");
    // Every workflow-definition mutation takes this same lock. Holding it until
    // commit prevents a transition from racing state/transition deletion.
    if (!(await db.one("SELECT id FROM model_workflows WHERE id=$1 FOR UPDATE", workflowId))) throw new Error("This entity is not moderated.");
    const wf = await getWorkflow(workflowId);
    if (!wf) throw new Error("This entity is not moderated.");
    const tr = wf.transitions.find((transition) => transition.id === transitionId);
    if (!tr) {
      const transition = await db.one("SELECT workflow_id FROM model_workflow_transitions WHERE id=$1", transitionId);
      if (transition && Number(transition.workflow_id) !== Number(wf.id))
        throw new Error("Transition does not belong to this workflow.");
      throw new Error("Transition not found.");
    }
    if (Number(tr.workflow_id) !== Number(wf.id)) throw new Error("Transition does not belong to this workflow.");
    const current = await currentState(et, entityId, wf);
    if (tr.from_state !== current) throw new Error("This transition does not apply to the current state.");
    const toState = wf.states.find((s) => s.state === tr.to_state);
    if (!toState) throw new Error("Destination state not found.");
    if (!canTransition({
      user,
      minRole: tr.min_role,
      entityOwnerUserId: context.ownerUserId,
      entityAccess: context.contentType?.access,
      entityExists: true,
      destinationPublished: !!toState.published,
    })) throw new Error("You do not have permission to use this transition.");

    let reviewedRevisionId: number | undefined;
    if (et.revisionable) {
      if (!Number.isSafeInteger(revisionId) || Number(revisionId) <= 0)
        throw new Error("A working revision id is required for revisionable transitions.");
      const revision = await db.one("SELECT * FROM revisions WHERE id=$1 AND post_id=$2 FOR UPDATE", revisionId, entityId);
      const latest = await db.one("SELECT * FROM revisions WHERE post_id=$1 AND is_working=1 ORDER BY id DESC LIMIT 1 FOR UPDATE", entityId);
      if (!revision || Number(revision.is_working) !== 1 || !latest || Number(latest.id) !== Number(revision.id)
        || String(revision.moderation_state || "") !== current)
        throw new Error("The reviewed working revision is stale. Refresh moderation and try again.");
      reviewedRevisionId = Number(revision.id);
    }

    const t = now();
    const adapter = adapterFor(et);
    if (reviewedRevisionId != null) {
      if (toState.published) {
        await adapter.promoteRevision(entityId, reviewedRevisionId, tr.to_state);
        await db.execute("UPDATE revisions SET is_working=0 WHERE post_id=$1 AND id<>$2 AND is_working=1", entityId, reviewedRevisionId);
      }
      else {
        await db.execute("UPDATE revisions SET moderation_state=$1 WHERE id=$2 AND is_working=1", tr.to_state, reviewedRevisionId);
        if (adapter.isPublished(row)) await adapter.setPublished(entityId, false);
      }
    }
    else {
      await db.execute(
        `UPDATE ${et.table} SET ${et.publishedKey}=$1, moderation_state=$2, updated_at=$3 WHERE ${et.idKey}=$4`,
        toState.published ? "publish" : "draft", tr.to_state, t, entityId,
      );
    }
    return { applied: true, state: tr.to_state, locale: row.lang ? String(row.lang) : undefined };
  });
}

export async function pendingItems(user?: User | null): Promise<Array<{ entityTable: string; entityId: number; title: string; state: string; contentTypeId: number | null; }>> {
  const db = getDb();
  const out: Array<{ entityTable: string; entityId: number; title: string; state: string; contentTypeId: number | null; }> = [];
  const posts = await db.many(
    `SELECT DISTINCT ON (r.post_id) r.post_id, p.title, p.author_id, r.moderation_state AS state
       FROM revisions r JOIN posts p ON p.id=r.post_id
       JOIN model_entity_bundles b ON b.entity_table='posts' AND b.entity_id=p.id
       JOIN model_content_types ct ON ct.id=b.content_type_id
      WHERE r.is_working=1 AND NULLIF(r.moderation_state,'') IS NOT NULL AND ct.workflow_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM model_workflow_states ws
          WHERE ws.workflow_id=ct.workflow_id
            AND ws.state=r.moderation_state AND ws.published=1
        )
      ORDER BY r.post_id, r.id DESC`,
  );
  for (const r of posts) {
    if (user) {
      const context = await getEntityAccessContext("posts", Number(r.post_id));
      if (!context.row || context.bundleMismatch || !canAccessEntity(user, "view", { access: context.contentType?.access, ownerUserId: context.ownerUserId, exists: true })) continue;
    }
    const ct = await db.one("SELECT content_type_id FROM model_entity_bundles WHERE entity_table='posts' AND entity_id=$1", Number(r.post_id));
    out.push({ entityTable: "posts", entityId: Number(r.post_id), title: String(r.title), state: String(r.state), contentTypeId: ct ? Number(ct.content_type_id) : null });
  }
  const products = await db.many(
    `SELECT p.id, p.name AS title, p.moderation_state AS state
       FROM products p
       JOIN model_entity_bundles b ON b.entity_table='products' AND b.entity_id=p.id
       JOIN model_content_types ct ON ct.id=b.content_type_id
      WHERE p.moderation_state IS NOT NULL AND ct.workflow_id IS NOT NULL
        AND p.status <> 'publish'
        AND NOT EXISTS (
          SELECT 1 FROM model_workflow_states ws
          WHERE ws.workflow_id=ct.workflow_id
            AND ws.state=p.moderation_state AND ws.published=1
        )
      ORDER BY p.id`,
  );
  for (const r of products) {
    const context = await getEntityAccessContext("products", Number(r.id));
    if (!context.row || context.bundleMismatch || !canViewEntity(user || null, context)) continue;
    if (user && !parseAccessRules(context.contentType?.access).configured && !canManage(user)) continue;
    const ct = await db.one("SELECT content_type_id FROM model_entity_bundles WHERE entity_table='products' AND entity_id=$1", Number(r.id));
    out.push({ entityTable: "products", entityId: Number(r.id), title: String(r.title), state: String(r.state), contentTypeId: ct ? Number(ct.content_type_id) : null });
  }
  return out;
}

export { canPublish, canManage };
export type { EntityAdapter };
export { adapterFor, adapterForTable, adapterForEntity };
