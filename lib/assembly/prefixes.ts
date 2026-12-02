import { getDb, now, withTransaction } from "@/lib/db";
import { getForum } from "./forums";
import { forumCan, type AssemblyViewer } from "./permissions";
import { slugify } from "./utils";

export const ASSEMBLY_PREFIX_LABEL_MAX = 80;
export const ASSEMBLY_PREFIX_SLUG_MAX = 100;
export const ASSEMBLY_PREFIX_ORDER_MAX = 1_000_000;
export const ASSEMBLY_PREFIX_LIST_MAX = 1000;

export interface AssemblyPrefix {
  id: number;
  forumId: number | null;
  label: string;
  title: string;
  slug: string;
  color: string;
  sortOrder: number;
  active: boolean;
  required: boolean;
  createdAt: string;
  updatedAt: string;
  forumTitle?: string | null;
}

export interface AssemblyPrefixInput {
  forumId: number | null;
  label: string;
  slug?: string;
  color?: string;
  sortOrder?: number;
  active?: boolean;
  required?: boolean;
}

export interface AssemblyPrefixSelection {
  id?: unknown;
  slug?: unknown;
  label?: unknown;
}

export class AssemblyPrefixValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssemblyPrefixValidationError";
  }
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^[1-9]\d*$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function validateAssemblyPrefixId(value: unknown): number {
  const id = positiveInteger(value);
  if (id === null || id < 1 || id > 2_147_483_647) {
    throw new AssemblyPrefixValidationError("A valid prefix ID is required.");
  }
  return id;
}

export function validateAssemblyPrefixForumId(value: unknown): number | null {
  if (value === null) return null;
  const id = positiveInteger(value);
  if (id === null || id < 1 || id > 2_147_483_647) {
    throw new AssemblyPrefixValidationError("Choose a valid forum or the global scope.");
  }
  return id;
}

function validateLabel(value: unknown): string {
  if (typeof value !== "string") throw new AssemblyPrefixValidationError("Prefix label is required.");
  if (value.length > ASSEMBLY_PREFIX_LABEL_MAX) {
    throw new AssemblyPrefixValidationError(`Prefix label must be ${ASSEMBLY_PREFIX_LABEL_MAX} characters or fewer.`);
  }
  const label = value.trim();
  if (!label) throw new AssemblyPrefixValidationError("Prefix label is required.");
  if (/[\u0000-\u001f\u007f]/u.test(label) || !/[\p{L}\p{N}]/u.test(label)) {
    throw new AssemblyPrefixValidationError("Prefix label contains invalid characters.");
  }
  return label;
}

function validateSlug(value: unknown, label: string): string {
  if (value === undefined || value === null || value === "") {
    const generated = slugify(label).slice(0, ASSEMBLY_PREFIX_SLUG_MAX).replace(/^-+|-+$/g, "");
    if (!generated) throw new AssemblyPrefixValidationError("Prefix label must contain a letter or number.");
    return generated;
  }
  if (typeof value !== "string") throw new AssemblyPrefixValidationError("Prefix slug must be text.");
  const slug = value.trim().toLowerCase();
  if (!slug || slug.length > ASSEMBLY_PREFIX_SLUG_MAX || !/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(slug)) {
    throw new AssemblyPrefixValidationError("Prefix slug may contain only letters, numbers, and single hyphens.");
  }
  return slug;
}

function validateColor(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim())) {
    throw new AssemblyPrefixValidationError("Prefix color must be a hexadecimal color.");
  }
  const color = value.trim().toLowerCase();
  return color.length === 4 ? `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}` : color;
}

function validateOrder(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const order = typeof value === "number"
    ? value
    : typeof value === "string" && /^(?:0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(order) || order < 0 || order > ASSEMBLY_PREFIX_ORDER_MAX) {
    throw new AssemblyPrefixValidationError(`Prefix order must be between 0 and ${ASSEMBLY_PREFIX_ORDER_MAX}.`);
  }
  return order;
}

function validateFlag(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined) return fallback;
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false") return false;
  throw new AssemblyPrefixValidationError(`${label} must be active or inactive.`);
}

function fromRow(row: Record<string, any>): AssemblyPrefix {
  const label = String(row.title || "");
  return {
    id: Number(row.id),
    forumId: row.forum_id == null ? null : Number(row.forum_id),
    label,
    title: label,
    slug: String(row.slug || slugify(label) || `prefix-${row.id}`),
    color: String(row.color || ""),
    sortOrder: Number(row.sort_order) || 0,
    active: Number(row.active) === 1,
    required: Number(row.required) === 1,
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
    forumTitle: row.forum_title == null ? null : String(row.forum_title),
  };
}

export async function listAssemblyPrefixes(options: {
  forumId?: number | null;
  forumIds?: number[];
  activeOnly?: boolean;
} = {}): Promise<AssemblyPrefix[]> {
  const clauses: string[] = [];
  const values: unknown[] = [];
  if (options.activeOnly) clauses.push("p.active=1");
  if (options.forumId !== undefined) {
    values.push(options.forumId);
    clauses.push(options.forumId === null ? "p.forum_id IS NULL" : `p.forum_id=$${values.length}`);
  }
  if (options.forumIds !== undefined) {
    values.push(options.forumIds);
    clauses.push(`(p.forum_id IS NULL OR p.forum_id=ANY($${values.length}::int[]))`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await getDb().many(
    `SELECT p.id,p.forum_id,p.title,p.slug,p.color,p.sort_order,p.active,p.required,p.created_at,p.updated_at,
      f.title AS forum_title
     FROM ry_assembly_prefixes p
     LEFT JOIN ry_assembly_forums f ON f.id=p.forum_id
     ${where}
     ORDER BY p.forum_id NULLS FIRST,p.sort_order ASC,p.title ASC,p.id ASC
     LIMIT ${ASSEMBLY_PREFIX_LIST_MAX}`,
    ...values,
  );
  return rows.map(fromRow);
}

export async function getAssemblyPrefix(id: number): Promise<AssemblyPrefix | null> {
  const prefixId = validateAssemblyPrefixId(id);
  const row = await getDb().one(
    `SELECT p.id,p.forum_id,p.title,p.slug,p.color,p.sort_order,p.active,p.required,p.created_at,p.updated_at,
      f.title AS forum_title
     FROM ry_assembly_prefixes p
     LEFT JOIN ry_assembly_forums f ON f.id=p.forum_id
     WHERE p.id=$1`,
    prefixId,
  );
  return row ? fromRow(row) : null;
}

async function ensureForum(forumId: number | null): Promise<void> {
  if (forumId === null) return;
  if (!(await getForum(forumId))) throw new AssemblyPrefixValidationError("Forum not found.");
}

async function ensureUnique(forumId: number | null, label: string, slug: string, excludeId = 0): Promise<void> {
  const duplicate = await getDb().one(
    `SELECT id FROM ry_assembly_prefixes
     WHERE forum_id IS NOT DISTINCT FROM $1 AND id<>$2 AND (lower(title)=lower($3) OR lower(slug)=lower($4))
     LIMIT 1`,
    forumId, excludeId, label, slug,
  );
  if (duplicate) throw new AssemblyPrefixValidationError("A prefix with this label or slug already exists in that scope.");
}

function uniqueFailure(error: unknown): never {
  if ((error as { code?: string })?.code === "23505") {
    throw new AssemblyPrefixValidationError("A prefix with this label or slug already exists in that scope.");
  }
  throw error;
}

export async function createAssemblyPrefix(input: AssemblyPrefixInput): Promise<AssemblyPrefix> {
  const forumId = validateAssemblyPrefixForumId(input?.forumId);
  const label = validateLabel(input?.label);
  const slug = validateSlug(input?.slug, label);
  const color = validateColor(input?.color);
  const sortOrder = validateOrder(input?.sortOrder);
  const active = validateFlag(input?.active, true, "Prefix status");
  const required = validateFlag(input?.required, false, "Prefix requirement");
  await ensureForum(forumId);
  await ensureUnique(forumId, label, slug);
  const timestamp = now();
  try {
    const row = await getDb().one(
      `INSERT INTO ry_assembly_prefixes
        (forum_id,title,slug,color,sort_order,active,required,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING *`,
      forumId, label, slug, color, sortOrder, active ? 1 : 0, required ? 1 : 0, timestamp,
    );
    return { ...fromRow(row), forumTitle: forumId === null ? null : (await getForum(forumId))?.title || null };
  } catch (error) {
    uniqueFailure(error);
  }
}

export async function updateAssemblyPrefix(id: number, input: Partial<AssemblyPrefixInput>): Promise<AssemblyPrefix | null> {
  const prefixId = validateAssemblyPrefixId(id);
  const current = await getAssemblyPrefix(prefixId);
  if (!current) return null;
  const forumId = input.forumId === undefined ? current.forumId : validateAssemblyPrefixForumId(input.forumId);
  const label = input.label === undefined ? current.label : validateLabel(input.label);
  const slug = input.slug === undefined ? current.slug : validateSlug(input.slug, label);
  const color = input.color === undefined ? current.color : validateColor(input.color);
  const sortOrder = input.sortOrder === undefined ? current.sortOrder : validateOrder(input.sortOrder);
  const active = validateFlag(input.active, current.active, "Prefix status");
  const required = validateFlag(input.required, current.required, "Prefix requirement");
  await ensureForum(forumId);
  await ensureUnique(forumId, label, slug, prefixId);
  try {
    await getDb().execute(
      `UPDATE ry_assembly_prefixes
       SET forum_id=$2,title=$3,slug=$4,color=$5,sort_order=$6,active=$7,required=$8,updated_at=$9
       WHERE id=$1`,
      prefixId, forumId, label, slug, color, sortOrder, active ? 1 : 0, required ? 1 : 0, now(),
    );
  } catch (error) {
    uniqueFailure(error);
  }
  return getAssemblyPrefix(prefixId);
}

export async function deleteAssemblyPrefix(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM ry_assembly_prefixes WHERE id=$1", validateAssemblyPrefixId(id));
  return result.changes > 0;
}

export async function reorderAssemblyPrefixes(forumId: number | null, ids: unknown): Promise<AssemblyPrefix[]> {
  const scope = validateAssemblyPrefixForumId(forumId);
  if (!Array.isArray(ids) || !ids.length || ids.length > ASSEMBLY_PREFIX_LIST_MAX) {
    throw new AssemblyPrefixValidationError("A non-empty prefix order is required.");
  }
  const requested = ids.map(validateAssemblyPrefixId);
  if (new Set(requested).size !== requested.length) {
    throw new AssemblyPrefixValidationError("Prefix order cannot contain duplicates.");
  }
  await ensureForum(scope);
  return withTransaction(async () => {
    const rows = await getDb().many(
      `SELECT id FROM ry_assembly_prefixes WHERE forum_id IS NOT DISTINCT FROM $1 ORDER BY sort_order,title,id FOR UPDATE`,
      scope,
    );
    const byId = new Map(rows.map((row) => [Number(row.id), Number(row.id)]));
    if (requested.some((id) => !byId.has(id))) {
      throw new AssemblyPrefixValidationError("Every reordered prefix must exist in the selected scope.");
    }
    const requestedSet = new Set(requested);
    const ordered = [...requested, ...rows.map((row) => Number(row.id)).filter((id) => !requestedSet.has(id))];
    const timestamp = now();
    for (const [index, id] of ordered.entries()) {
      await getDb().execute("UPDATE ry_assembly_prefixes SET sort_order=$2,updated_at=$3 WHERE id=$1", id, index * 10, timestamp);
    }
    return listAssemblyPrefixes({ forumId: scope });
  });
}

/**
 * Resolves a composer selection to the denormalized label stored in
 * ry_assembly_topics.prefix. A string is accepted as a slug or label; an object
 * can additionally carry the prefix ID to disambiguate global/forum overrides.
 * Call only after the topic route has authorized the forum action.
 */
export async function resolveTopicPrefix(viewer: AssemblyViewer, forumId: number, value: unknown): Promise<string> {
  const id = validateAssemblyPrefixForumId(forumId);
  if (id === null) throw new AssemblyPrefixValidationError("Forum not found.");
  const forum = await getForum(id);
  if (!forum || (forum.status !== "active" && viewer.role !== "administrator")) {
    throw new AssemblyPrefixValidationError("Forum not found.");
  }
  if (!(await forumCan(viewer, forum, "view"))) throw new AssemblyPrefixValidationError("Forbidden");
  const prefixes = await listAssemblyPrefixes({ forumId: id, activeOnly: true });
  let selection: AssemblyPrefixSelection;
  if (value == null) selection = {};
  else if (typeof value === "string") selection = { slug: value };
  else if (typeof value === "object" && !Array.isArray(value)) selection = value as AssemblyPrefixSelection;
  else throw new AssemblyPrefixValidationError("The selected topic prefix is invalid.");

  const prefixId = selection.id === undefined ? null : validateAssemblyPrefixId(selection.id);
  for (const key of ["slug", "label"] as const) {
    if (selection[key] !== undefined && selection[key] !== null && typeof selection[key] !== "string") {
      throw new AssemblyPrefixValidationError("The selected topic prefix is invalid.");
    }
  }
  const slug = String(selection.slug || "").trim().toLocaleLowerCase();
  const label = String(selection.label || "").trim().toLocaleLowerCase();
  if (!prefixId && !slug && !label) {
    if (prefixes.some((prefix) => prefix.required)) {
      throw new AssemblyPrefixValidationError("Please choose a topic prefix.");
    }
    return "";
  }
  if (slug.length > ASSEMBLY_PREFIX_SLUG_MAX || label.length > ASSEMBLY_PREFIX_LABEL_MAX) {
    throw new AssemblyPrefixValidationError("The selected topic prefix is invalid.");
  }
  const matches = prefixes.filter((prefix) =>
    (!prefixId || prefix.id === prefixId)
    && (!slug || prefix.slug.toLocaleLowerCase() === slug)
    && (!label || prefix.label.toLocaleLowerCase() === label),
  );
  const prefix = matches.find((item) => item.forumId === id) || matches[0];
  if (!prefix) throw new AssemblyPrefixValidationError("The selected topic prefix is not available.");
  return prefix.label;
}
