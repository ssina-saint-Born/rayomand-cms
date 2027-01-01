import { getDb, now } from "../db";
import { parseJson } from "../shop/core";
import { ROLE_RANK, type User } from "../types";
import { parseAccessRules } from "./access";
import { resolveBundleEntityType } from "./entityTypes";

// Views-style no-code query/display builder. Client-provided field tags,
// operators and directions are resolved through this server-side catalog;
// none of them are ever interpolated into SQL as identifiers.

export const VIEW_BASES = ["posts", "products", "media"] as const;
export const VIEW_DISPLAYS = ["list", "table", "grid"] as const;
export const VIEW_ACCESS = ["editor", "authenticated", "public"] as const;
export const PAGER_TYPES = ["full", "simple", "none"] as const;
export const FILTER_OPERATORS = ["=", "!=", "contains", ">", "<", "in", "empty"] as const;
export const MAX_PER_PAGE = 100;
export const MAX_PAGE = 100_000;

export type ViewBase = (typeof VIEW_BASES)[number];
export type ViewDisplay = (typeof VIEW_DISPLAYS)[number];
export type ViewAccess = (typeof VIEW_ACCESS)[number];
export type PagerType = (typeof PAGER_TYPES)[number];
export type FilterOperator = (typeof FILTER_OPERATORS)[number];
export type FieldValueType = "text" | "integer" | "decimal" | "boolean" | "datetime";
export type ViewRelation = "author" | "featured_media" | "bundle";
export type ViewUser = Pick<User, "role"> & { id?: number };

export interface ViewFieldSpec {
  field: string;
  label?: string;
}

export interface ViewFilterSpec {
  field: string;
  operator: FilterOperator;
  value?: unknown;
  exposed: boolean;
  label?: string;
}

export interface ViewSortSpec {
  field: string;
  direction: "asc" | "desc";
}

export interface ViewDefinition {
  machine_name: string;
  label: string;
  base: ViewBase;
  display: ViewDisplay;
  query: Record<string, unknown>;
  fields: ViewFieldSpec[];
  filters: ViewFilterSpec[];
  sorts: ViewSortSpec[];
  pager: { type: PagerType; per_page: number };
  access: ViewAccess;
  published: boolean;
}

export interface DcView extends ViewDefinition {
  id: number;
  created_at: string;
  updated_at: string;
}

export interface ViewFieldDefinition {
  field: string;
  label: string;
  kind: "native" | "relationship" | "custom";
  valueType: FieldValueType;
  multiple?: boolean;
  content_types?: string[];
  machine_name?: string;
  content_type_machine?: string;
  // Server-side catalog metadata used to compile field ACLs into SQL.
  access?: unknown;
  // Present only on server-side catalog entries. Always a static expression.
  sql?: string;
  relation?: ViewRelation;
}

export interface ViewEntityAccessRule {
  id: number;
  access: unknown;
  compatible: boolean;
}

export type ViewValidation =
  | { ok: true; value: ViewDefinition }
  | { ok: false; message: string };

const BASE_TABLES: Record<ViewBase, string> = {
  posts: "posts",
  products: "products",
  media: "media",
};

const NATIVE_FIELDS: Record<ViewBase, Array<[string, FieldValueType]>> = {
  posts: [
    ["id", "integer"], ["type", "text"], ["title", "text"], ["slug", "text"],
    ["content", "text"], ["excerpt", "text"], ["status", "text"],
    ["author_id", "integer"], ["parent_id", "integer"], ["featured_media_id", "integer"],
    ["comment_status", "text"], ["sticky", "integer"], ["format", "text"],
    ["menu_order", "integer"], ["created_at", "datetime"], ["updated_at", "datetime"],
    ["published_at", "datetime"], ["lang", "text"], ["translation_id", "integer"],
  ],
  products: [
    ["id", "integer"], ["type", "text"], ["parent_id", "integer"], ["name", "text"],
    ["slug", "text"], ["description", "text"], ["short_description", "text"],
    ["status", "text"], ["sku", "text"], ["regular_price", "decimal"],
    ["sale_price", "decimal"], ["price", "decimal"], ["stock_status", "text"],
    ["stock_quantity", "integer"], ["manage_stock", "integer"], ["virtual", "integer"],
    ["downloadable", "integer"], ["featured", "integer"], ["catalog_visibility", "text"],
    ["weight", "text"], ["rating_count", "integer"], ["average_rating", "decimal"],
    ["total_sales", "integer"], ["created_at", "datetime"], ["updated_at", "datetime"],
  ],
  media: [
    ["id", "integer"], ["filename", "text"], ["mime", "text"], ["size", "integer"],
    ["width", "integer"], ["height", "integer"], ["alt", "text"], ["caption", "text"],
    ["title", "text"], ["uploaded_by", "integer"], ["created_at", "datetime"],
    ["visibility", "text"], ["access_role", "text"], ["lang", "text"],
    ["translation_id", "integer"],
  ],
};

const RELATIONSHIP_FIELDS: Record<ViewBase, Array<[string, FieldValueType, ViewRelation]>> = {
  posts: [
    ["author.id", "integer", "author"],
    ["author.display_name", "text", "author"],
    ["author.username", "text", "author"],
    ["featured_media.id", "integer", "featured_media"],
    ["featured_media.title", "text", "featured_media"],
    ["featured_media.filename", "text", "featured_media"],
    ["featured_media.alt", "text", "featured_media"],
    ["featured_media.mime", "text", "featured_media"],
    ["featured_media.width", "integer", "featured_media"],
    ["featured_media.height", "integer", "featured_media"],
  ],
  products: [],
  media: [],
};

const BUNDLE_FIELDS: Array<[string, FieldValueType]> = [
  ["bundle.id", "integer"],
  ["bundle.machine_name", "text"],
  ["bundle.label", "text"],
];

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isViewBase(value: unknown): value is ViewBase {
  return typeof value === "string" && (VIEW_BASES as readonly string[]).includes(value);
}

function humanize(field: string): string {
  const special: Record<string, string> = { id: "ID", sku: "SKU", mime: "MIME", url: "URL", lang: "Language" };
  return field.split(".").pop()!.split("_").map((part) => special[part] || part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

export function staticViewFields(base: ViewBase): ViewFieldDefinition[] {
  const native = NATIVE_FIELDS[base].map(([field, valueType]) => ({
    field,
    label: humanize(field),
    kind: "native" as const,
    valueType,
    sql: `v.${field}`,
  }));
  const relationships = RELATIONSHIP_FIELDS[base].map(([field, valueType, relation]) => ({
    field,
    label: humanize(field),
    kind: "relationship" as const,
    valueType,
    relation,
    sql: relationshipSql(relation, field.split(".")[1]),
  }));
  const bundles = BUNDLE_FIELDS.map(([field, valueType]) => ({
    field,
    label: humanize(field),
    kind: "relationship" as const,
    valueType,
    relation: "bundle" as const,
    sql: relationshipSql("bundle", field.split(".")[1]),
  }));
  return [...native, ...relationships, ...bundles];
}

function relationshipSql(relation: ViewRelation, column: string): string {
  // Both relation and column originate in the static maps above.
  if (relation === "author") return `rel_author.${column}`;
  if (relation === "featured_media") return `rel_featured_media.${column}`;
  return `rel_bundle_type.${column}`;
}

function customValueType(fieldType: string): FieldValueType {
  if (fieldType === "integer") return "integer";
  if (fieldType === "decimal") return "decimal";
  if (fieldType === "boolean") return "boolean";
  if (fieldType === "datetime") return "datetime";
  if (fieldType === "entity_reference" || fieldType === "media_reference") return "integer";
  return "text";
}

function defaultFields(base: ViewBase): ViewFieldSpec[] {
  const defaults: Record<ViewBase, string[]> = {
    posts: ["id", "title", "status", "created_at"],
    products: ["id", "name", "status", "price"],
    media: ["id", "title", "filename", "mime"],
  };
  return defaults[base].map((field) => ({ field }));
}

/** Fetch the safe field catalog for a base, including bundle custom fields. */
export async function getViewFieldCatalog(base: ViewBase): Promise<ViewFieldDefinition[]> {
  const rows = await getDb().many(`
    SELECT ct.id AS content_type_id, ct.machine_name AS content_type_machine,
      ct.label AS content_type_label, ct.base_type, ct.entity_type,
      f.id AS field_id, f.machine_name AS field_machine, f.label AS field_label,
      f.field_type, f.cardinality, f.settings,
      EXISTS (
        SELECT 1 FROM model_entity_bundles b
        WHERE b.entity_table=$1 AND b.content_type_id=ct.id
      ) AS used_on_base
    FROM model_content_types ct
    LEFT JOIN model_fields f ON f.content_type_id=ct.id
    ORDER BY ct.position, ct.id, f.position, f.id
  `, base);

  const MACHINE_NAME = /^[a-z][a-z0-9_]{0,63}$/;
  const compatibleRows = rows.filter((row) => {
    return !!row.used_on_base || resolveBundleEntityType(row).table === base;
  }).filter((row) => row.field_id
    && MACHINE_NAME.test(String(row.field_machine || ""))
    && MACHINE_NAME.test(String(row.content_type_machine || "")));
  const machineCounts = new Map<string, number>();
  for (const row of compatibleRows) {
    const machine = String(row.field_machine);
    machineCounts.set(machine, (machineCounts.get(machine) || 0) + 1);
  }
  const custom: ViewFieldDefinition[] = [];
  for (const row of compatibleRows) {
    const machine = String(row.field_machine);
    const contentType = String(row.content_type_machine);
    const settings = parseJson<Record<string, unknown>>(row.settings, {});
    const definition: ViewFieldDefinition = {
      field: `field.${contentType}.${machine}`,
      machine_name: machine,
      content_type_machine: contentType,
      label: String(row.field_label || humanize(machine)),
      kind: "custom",
      valueType: customValueType(String(row.field_type || "text")),
      multiple: Number(row.cardinality) === -1 || Number(row.cardinality) > 1,
      content_types: [String(row.content_type_label || contentType)],
      access: settings && typeof settings === "object" ? settings.access ?? {} : {},
    };
    custom.push(definition);
    if (machineCounts.get(machine) === 1) custom.push({ ...definition, field: `field.${machine}` });
  }
  return [...staticViewFields(base), ...custom];
}

export async function getViewFieldCatalogs(): Promise<Record<ViewBase, ViewFieldDefinition[]>> {
  const [posts, products, media] = await Promise.all(VIEW_BASES.map((base) => getViewFieldCatalog(base)));
  return { posts, products, media };
}

export async function getViewEntityAccessRules(base: ViewBase): Promise<ViewEntityAccessRule[]> {
  const rows = await getDb().many("SELECT id, access, base_type, entity_type FROM model_content_types");
  return rows.map((row) => ({
    id: Number(row.id),
    access: row.access,
    compatible: resolveBundleEntityType(row).table === base,
  }));
}

function operatorsFor(valueType: FieldValueType): FilterOperator[] {
  if (valueType === "boolean") return ["=", "!=", "in", "empty"];
  if (valueType === "text") return [...FILTER_OPERATORS];
  return ["=", "!=", ">", "<", "in", "empty"];
}

function validScalar(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value));
}

function validTypedScalar(value: unknown, valueType: FieldValueType): boolean {
  if (!validScalar(value) || value === null) return validScalar(value);
  if (typeof value === "string" && value.length > 1000) return false;
  if (valueType === "text") return true;
  if (valueType === "integer") return typeof value === "number" ? Number.isInteger(value) : typeof value === "string" && /^-?\d+$/.test(value);
  if (valueType === "decimal") return typeof value === "number" || (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)));
  if (valueType === "boolean") return typeof value === "boolean" || value === 0 || value === 1 || value === "0" || value === "1" || value === "true" || value === "false";
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(Date.parse(value));
}

function candidateDefinition(input: Record<string, any>, existing?: ViewDefinition): Record<string, any> {
  const base = input.base !== undefined ? input.base : existing?.base ?? "posts";
  const fallbackFields = existing?.fields.length ? existing.fields : defaultFields(isViewBase(base) ? base : "posts");
  return {
    machine_name: input.machine_name !== undefined ? input.machine_name : existing?.machine_name ?? "",
    label: input.label !== undefined ? input.label : existing?.label ?? "",
    base,
    display: input.display !== undefined ? input.display : existing?.display ?? "list",
    query: input.query !== undefined ? input.query : existing?.query ?? {},
    fields: input.fields !== undefined ? input.fields : fallbackFields,
    filters: input.filters !== undefined ? input.filters : existing?.filters ?? [],
    sorts: input.sorts !== undefined ? input.sorts : existing?.sorts ?? [],
    pager: input.pager !== undefined ? input.pager : existing?.pager ?? { type: "full", per_page: 10 },
    access: input.access !== undefined ? input.access : existing?.access ?? "editor",
    published: input.published !== undefined ? input.published : existing?.published ?? false,
  };
}

/** Merge a partial PATCH before validating the complete definition. */
export function mergeViewDefinition(existing: ViewDefinition, input: Record<string, any>): Record<string, any> {
  if (!isRecord(input)) throw new Error("Invalid view definition.");
  return candidateDefinition(input, existing);
}

/** Pure structural/allowlist validation. A server catalog is required for custom fields. */
export function validateView(input: unknown, catalog?: ViewFieldDefinition[]): ViewValidation {
  if (!isRecord(input)) return { ok: false, message: "Invalid view definition." };
  const candidate = candidateDefinition(input);
  const machine = typeof candidate.machine_name === "string" ? candidate.machine_name.trim() : "";
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(machine)) return { ok: false, message: "Use a lowercase machine name with letters, numbers and underscores." };
  const label = typeof candidate.label === "string" ? candidate.label.trim() : "";
  if (!label) return { ok: false, message: "A label is required." };
  if (label.length > 160) return { ok: false, message: "The label is too long." };
  if (!isViewBase(candidate.base)) return { ok: false, message: "Invalid view base." };
  if (!(VIEW_DISPLAYS as readonly unknown[]).includes(candidate.display)) return { ok: false, message: "Display must be list, table or grid." };
  if (!(VIEW_ACCESS as readonly unknown[]).includes(candidate.access)) return { ok: false, message: "Access must be editor, authenticated or public." };
  if (typeof candidate.published !== "boolean" && candidate.published !== 0 && candidate.published !== 1) return { ok: false, message: "Published must be true or false." };
  if (!isRecord(candidate.query)) return { ok: false, message: "Query options must be an object." };

  const fieldMap = new Map((catalog ?? staticViewFields(candidate.base)).map((field) => [field.field, field]));
  if (!Array.isArray(candidate.fields) || candidate.fields.length < 1 || candidate.fields.length > 50) {
    return { ok: false, message: "Select between 1 and 50 fields." };
  }
  const selected = new Set<string>();
  const fields: ViewFieldSpec[] = [];
  for (const item of candidate.fields) {
    if (!isRecord(item) || typeof item.field !== "string" || !fieldMap.has(item.field)) {
      return { ok: false, message: `Unknown field '${isRecord(item) ? String(item.field) : ""}'.` };
    }
    if (selected.has(item.field)) return { ok: false, message: `Field '${item.field}' is selected more than once.` };
    if (item.label !== undefined && (typeof item.label !== "string" || item.label.length > 160)) return { ok: false, message: "Field labels must be strings up to 160 characters." };
    selected.add(item.field);
    fields.push({ field: item.field, ...(item.label !== undefined ? { label: item.label.trim() } : {}) });
  }

  if (!Array.isArray(candidate.filters) || candidate.filters.length > 30) return { ok: false, message: "Filters must be an array of at most 30 items." };
  const exposedFields = new Set<string>();
  const filters: ViewFilterSpec[] = [];
  for (const item of candidate.filters) {
    if (!isRecord(item) || typeof item.field !== "string" || !fieldMap.has(item.field)) {
      return { ok: false, message: `Unknown filter field '${isRecord(item) ? String(item.field) : ""}'.` };
    }
    const def = fieldMap.get(item.field)!;
    if (!(FILTER_OPERATORS as readonly unknown[]).includes(item.operator) || !operatorsFor(def.valueType).includes(item.operator as FilterOperator)) {
      return { ok: false, message: `Unsupported operator '${String(item.operator)}' for '${item.field}'.` };
    }
    if (item.exposed !== undefined && typeof item.exposed !== "boolean") return { ok: false, message: "Filter exposure must be true or false." };
    const exposed = item.exposed === true;
    if (exposed && exposedFields.has(item.field)) return { ok: false, message: `Only one exposed filter is allowed for '${item.field}'.` };
    if (exposed) exposedFields.add(item.field);
    if (item.label !== undefined && (typeof item.label !== "string" || item.label.length > 160)) return { ok: false, message: "Filter labels must be strings up to 160 characters." };
    const hasValue = Object.prototype.hasOwnProperty.call(item, "value");
    if (item.operator !== "empty" && !exposed && (!hasValue || item.value === undefined)) {
      return { ok: false, message: `Fixed filter '${item.field}' needs a value.` };
    }
    if (hasValue && item.operator === "in") {
      if (!Array.isArray(item.value) || (!exposed && item.value.length < 1) || item.value.length > 100 || !item.value.every((value) => validTypedScalar(value, def.valueType))) {
        return { ok: false, message: "The 'in' filter needs 1 to 100 values valid for this field." };
      }
    } else if (hasValue && item.value !== undefined && !validScalar(item.value)) {
      return { ok: false, message: "Filter values must be scalar values." };
    }
    if (item.operator !== "empty" && item.operator !== "in" && item.value !== undefined && !validTypedScalar(item.value, def.valueType)) {
      return { ok: false, message: `Filter value is not valid for '${item.field}'.` };
    }
    if (typeof item.value === "string" && item.value.length > 1000) return { ok: false, message: "Filter value is too long." };
    filters.push({
      field: item.field,
      operator: item.operator,
      exposed,
      ...(item.value !== undefined ? { value: item.value } : {}),
      ...(item.label !== undefined ? { label: item.label.trim() } : {}),
    });
  }

  if (!Array.isArray(candidate.sorts) || candidate.sorts.length > 10) return { ok: false, message: "Sorts must be an array of at most 10 items." };
  const sorted = new Set<string>();
  const sorts: ViewSortSpec[] = [];
  for (const item of candidate.sorts) {
    if (!isRecord(item) || typeof item.field !== "string" || !fieldMap.has(item.field)) {
      return { ok: false, message: `Unknown sort field '${isRecord(item) ? String(item.field) : ""}'.` };
    }
    if (item.direction !== "asc" && item.direction !== "desc") return { ok: false, message: "Sort direction must be asc or desc." };
    if (sorted.has(item.field)) return { ok: false, message: `Field '${item.field}' is sorted more than once.` };
    sorted.add(item.field);
    sorts.push({ field: item.field, direction: item.direction });
  }

  if (!isRecord(candidate.pager) || !(PAGER_TYPES as readonly unknown[]).includes(candidate.pager.type) ||
    !Number.isInteger(candidate.pager.per_page) || candidate.pager.per_page < 1 || candidate.pager.per_page > MAX_PER_PAGE) {
    return { ok: false, message: `Pager per page must be between 1 and ${MAX_PER_PAGE}.` };
  }

  return {
    ok: true,
    value: {
      machine_name: machine,
      label,
      base: candidate.base,
      display: candidate.display,
      query: candidate.query,
      fields,
      filters,
      sorts,
      pager: { type: candidate.pager.type, per_page: candidate.pager.per_page },
      access: candidate.access,
      published: candidate.published === true || candidate.published === 1,
    },
  };
}

export async function validateViewDefinition(input: unknown): Promise<ViewValidation> {
  const base = isRecord(input) && isViewBase(input.base) ? input.base : "posts";
  return validateView(input, await getViewFieldCatalog(base));
}

function hydrate(row: any): DcView {
  const pager = parseJson(row.pager, { type: "full", per_page: 10 });
  return {
    id: Number(row.id),
    machine_name: String(row.machine_name || ""),
    label: String(row.label || ""),
    base: isViewBase(row.base) ? row.base : "posts",
    display: (VIEW_DISPLAYS as readonly string[]).includes(row.display) ? row.display as ViewDisplay : "list",
    query: isRecord(parseJson(row.query, {})) ? parseJson(row.query, {}) : {},
    fields: Array.isArray(parseJson(row.fields, [])) ? parseJson(row.fields, []) : [],
    filters: Array.isArray(parseJson(row.filters, [])) ? parseJson(row.filters, []) : [],
    sorts: Array.isArray(parseJson(row.sorts, [])) ? parseJson(row.sorts, []) : [],
    pager: isRecord(pager) && (PAGER_TYPES as readonly string[]).includes(pager.type) &&
      Number.isInteger(Number(pager.per_page)) && Number(pager.per_page) >= 1 && Number(pager.per_page) <= MAX_PER_PAGE
      ? { type: pager.type as PagerType, per_page: Number(pager.per_page) }
      : { type: "full", per_page: 10 },
    access: (VIEW_ACCESS as readonly string[]).includes(row.access) ? row.access as ViewAccess : "editor",
    published: Number(row.published) === 1,
    created_at: String(row.created_at || ""),
    updated_at: String(row.updated_at || ""),
  };
}

export async function listViews(): Promise<DcView[]> {
  const rows = await getDb().many("SELECT * FROM model_views ORDER BY id DESC");
  return rows.map(hydrate);
}

export async function getView(id: number): Promise<DcView | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = await getDb().one("SELECT * FROM model_views WHERE id=$1", id);
  return row ? hydrate(row) : null;
}

export async function createView(input: Record<string, any>): Promise<DcView> {
  if (!isRecord(input)) throw new Error("Invalid view definition.");
  const check = await validateViewDefinition(candidateDefinition(input));
  if (!check.ok) throw new Error(check.message);
  const view = check.value;
  const t = now();
  const result = await getDb().execute(
    `INSERT INTO model_views
      (machine_name,label,base,display,query,fields,filters,sorts,pager,access,published,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    view.machine_name, view.label, view.base, view.display, JSON.stringify(view.query),
    JSON.stringify(view.fields), JSON.stringify(view.filters), JSON.stringify(view.sorts),
    JSON.stringify(view.pager), view.access, view.published ? 1 : 0, t, t,
  );
  return (await getView(Number(result.id)))!;
}

export async function updateView(id: number, input: Record<string, any>): Promise<DcView> {
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid view id.");
  if (!isRecord(input)) throw new Error("Invalid view definition.");
  const existing = await getView(id);
  if (!existing) throw new Error("View not found.");
  // Merge first: a PATCH may change only one property, but the resulting
  // definition must still be valid as a whole (especially after a base change).
  const check = await validateViewDefinition(mergeViewDefinition(existing, input));
  if (!check.ok) throw new Error(check.message);
  const view = check.value;
  const t = now();
  await getDb().execute(
    `UPDATE model_views SET machine_name=$1,label=$2,base=$3,display=$4,query=$5,
      fields=$6,filters=$7,sorts=$8,pager=$9,access=$10,published=$11,updated_at=$12 WHERE id=$13`,
    view.machine_name, view.label, view.base, view.display, JSON.stringify(view.query),
    JSON.stringify(view.fields), JSON.stringify(view.filters), JSON.stringify(view.sorts),
    JSON.stringify(view.pager), view.access, view.published ? 1 : 0, t, id,
  );
  return (await getView(id))!;
}

export async function deleteView(id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid view id.");
  const result = await getDb().execute("DELETE FROM model_views WHERE id=$1 RETURNING id", id);
  if (!result.changes) throw new Error("View not found.");
}

export function viewAccessDecision(view: Pick<ViewDefinition, "access" | "published">, user: Pick<User, "role"> | null): { status: number; message: string } | null {
  const rank = user ? ROLE_RANK[user.role] : 0;
  if (view.access === "editor") {
    if (!user) return { status: 401, message: "Unauthorized" };
    if (rank < ROLE_RANK.editor) return { status: 403, message: "Forbidden" };
    return null;
  }
  if (view.access === "authenticated") {
    return user && rank > 0 ? null : { status: 401, message: "Unauthorized" };
  }
  if (view.access === "public") return view.published ? null : { status: 404, message: "View not found." };
  return { status: 403, message: "Forbidden" };
}

export class ViewAccessError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

class SqlBuilder {
  readonly params: unknown[] = [];
  bind(value: unknown): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }
}

function effectiveFields(view: ViewDefinition, catalog: ViewFieldDefinition[]): ViewFieldDefinition[] {
  if (view.fields.length) return view.fields.map((selected) => catalog.find((field) => field.field === selected.field)!);
  const base = isViewBase(view.base) ? view.base : "posts";
  return defaultFields(base).map((selected) => staticViewFields(base).find((field) => field.field === selected.field)!);
}

function ownerSql(base: ViewBase, alias = "v"): string {
  if (base === "posts") return `${alias}.author_id`;
  if (base === "media") return `${alias}.uploaded_by`;
  return "NULL";
}

function accessDecisionSql(access: unknown, owner: string, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  const rules = parseAccessRules(access);
  if (!rules.valid) return "FALSE";
  if (!rules.configured) return "TRUE";
  const rank = user ? ROLE_RANK[user.role] : 0;
  if (rank >= ROLE_RANK.editor) return "TRUE";
  const clauses: string[] = [];
  if (rules.view_roles?.length) {
    const minimum = Math.min(...rules.view_roles.map((role) => ROLE_RANK[role]));
    clauses.push(`${builder.bind(rank)} >= ${builder.bind(minimum)}`);
  }
  if (rules.owner_view !== false && user && Number.isSafeInteger(Number(user.id)) && Number(user.id) > 0) {
    clauses.push(`${owner} = ${builder.bind(Number(user.id))}`);
  }
  return clauses.length ? `(${clauses.join(" OR ")})` : "FALSE";
}

function fieldAccessSql(def: ViewFieldDefinition, base: ViewBase, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  return accessDecisionSql(def.access, ownerSql(base), user, builder);
}

function customJsonValueSql(def: ViewFieldDefinition, base: ViewBase, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  const table = BASE_TABLES[base];
  const machineParam = builder.bind(def.machine_name!);
  const contentTypeParam = def.content_type_machine ? builder.bind(def.content_type_machine) : null;
  const item = "COALESCE(sv.value::jsonb->'value',sv.value::jsonb->'target_id',sv.value::jsonb)";
  const value = `(SELECT CASE WHEN COUNT(*)=1 THEN (jsonb_agg(${item} ORDER BY sv.delta))[1]
    ELSE jsonb_agg(${item} ORDER BY sv.delta) END
    FROM model_field_values sv
    JOIN model_fields sf ON sf.id=sv.field_id
    JOIN model_content_types sct ON sct.id=sf.content_type_id
    JOIN model_entity_bundles sb ON sb.entity_table='${table}' AND sb.entity_id=sv.entity_id AND sb.content_type_id=sf.content_type_id
    WHERE sv.entity_table='${table}' AND sv.entity_id=v.id AND sf.machine_name=${machineParam}
      ${contentTypeParam ? `AND sct.machine_name=${contentTypeParam}` : ""})`;
  return `(CASE WHEN ${fieldAccessSql(def, base, user, builder)} THEN ${value} ELSE NULL END)`;
}

function customScalarSql(def: ViewFieldDefinition, base: ViewBase, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  const table = BASE_TABLES[base];
  const machineParam = builder.bind(def.machine_name!);
  const contentTypeParam = def.content_type_machine ? builder.bind(def.content_type_machine) : null;
  const scalar = `(SELECT CASE WHEN sv.value::jsonb ? 'value' THEN sv.value::jsonb->>'value'
    WHEN sv.value::jsonb ? 'target_id' THEN sv.value::jsonb->>'target_id'
    ELSE sv.value::jsonb::text END
    FROM model_field_values sv
    JOIN model_fields sf ON sf.id=sv.field_id
    JOIN model_content_types sct ON sct.id=sf.content_type_id
    JOIN model_entity_bundles sb ON sb.entity_table='${table}' AND sb.entity_id=sv.entity_id AND sb.content_type_id=sf.content_type_id
    WHERE sv.entity_table='${table}' AND sv.entity_id=v.id AND sf.machine_name=${machineParam}
      ${contentTypeParam ? `AND sct.machine_name=${contentTypeParam}` : ""}
    ORDER BY sv.delta LIMIT 1)`;
  const value = def.valueType === "integer" || def.valueType === "decimal" ? `CAST(${scalar} AS NUMERIC)` : scalar;
  return `(CASE WHEN ${fieldAccessSql(def, base, user, builder)} THEN ${value} ELSE NULL END)`;
}

function customFilterSql(def: ViewFieldDefinition, base: ViewBase, operator: FilterOperator, value: unknown, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  const table = BASE_TABLES[base];
  const machineParam = builder.bind(def.machine_name!);
  const contentTypeParam = def.content_type_machine ? builder.bind(def.content_type_machine) : null;
  const scalar = `CASE WHEN sv.value::jsonb ? 'value' THEN sv.value::jsonb->>'value'
    WHEN sv.value::jsonb ? 'target_id' THEN sv.value::jsonb->>'target_id'
    ELSE sv.value::jsonb::text END`;
  const expression = def.valueType === "integer" || def.valueType === "decimal"
    ? `CAST(${scalar} AS NUMERIC)`
    : def.valueType === "boolean" ? `CAST(${scalar} AS BOOLEAN)` : scalar;
  const from = `FROM model_field_values sv
    JOIN model_fields sf ON sf.id=sv.field_id
    JOIN model_content_types sct ON sct.id=sf.content_type_id
    JOIN model_entity_bundles sb ON sb.entity_table='${table}' AND sb.entity_id=sv.entity_id AND sb.content_type_id=sf.content_type_id
    WHERE sv.entity_table='${table}' AND sv.entity_id=v.id AND sf.machine_name=${machineParam}
      ${contentTypeParam ? `AND sct.machine_name=${contentTypeParam}` : ""}`;
  const accessible = fieldAccessSql(def, base, user, builder);
  if (operator === "empty") return `(${accessible} AND (NOT EXISTS (SELECT 1 ${from}) OR EXISTS (SELECT 1 ${from} AND (${scalar} IS NULL OR ${scalar}=''))))`;
  return `(${accessible} AND EXISTS (SELECT 1 ${from} AND ${comparisonSql(expression, operator, value, builder)}))`;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function comparisonSql(expression: string, operator: FilterOperator, value: unknown, builder: SqlBuilder): string {
  if (operator === "empty") return `(${expression} IS NULL OR ${expression}='')`;
  if (operator === "contains") {
    const parameter = builder.bind(`%${escapeLike(String(value))}%`);
    return `CAST(${expression} AS TEXT) ILIKE ${parameter} ESCAPE '\\'`;
  }
  if (operator === "in") {
    const values = Array.isArray(value) ? value : String(value).split(",").map((part) => part.trim()).filter(Boolean).slice(0, 100);
    if (!values.length) return "1=0";
    return `${expression} IN (${values.map((item) => builder.bind(item)).join(",")})`;
  }
  const parameter = builder.bind(value);
  if (operator === "=") return `${expression}=${parameter}`;
  if (operator === "!=") return `${expression}!=${parameter}`;
  if (operator === ">") return `${expression}>${parameter}`;
  if (operator === "<") return `${expression}<${parameter}`;
  throw new Error("Unsupported filter operator.");
}

function mediaAccessSql(alias: string, access: ViewAccess, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  if (access === "editor") return "1=1";
  if (access === "public") return `${alias}.visibility='public'`;
  const rank = builder.bind(user ? ROLE_RANK[user.role] : 0);
  const userId = builder.bind(user && Number.isSafeInteger(user.id) ? Number(user.id) : 0);
  return `(${alias}.visibility='public' OR (${alias}.visibility='private' AND (
    ${rank} >= ${ROLE_RANK.editor} OR ${alias}.uploaded_by=${userId} OR
    (${alias}.access_role IN ('administrator','editor','author','contributor','subscriber','customer') AND
      ${rank} >= CASE ${alias}.access_role
        WHEN 'administrator' THEN 5 WHEN 'editor' THEN 4 WHEN 'author' THEN 3
        WHEN 'contributor' THEN 2 ELSE 1 END)))`;
}

function joinsSql(relations: Set<string>, view: ViewDefinition, user: ViewUser | null | undefined, builder: SqlBuilder): string {
  const joins: string[] = [];
  if (relations.has("author")) joins.push("LEFT JOIN users rel_author ON rel_author.id=v.author_id");
  if (relations.has("featured_media")) {
    const mediaAccess = view.access === "editor" ? "" : ` AND ${mediaAccessSql("rel_featured_media", view.access, user, builder)}`;
    joins.push(`LEFT JOIN media rel_featured_media ON rel_featured_media.id=v.featured_media_id${mediaAccess}`);
  }
  if (relations.has("bundle")) {
    joins.push("LEFT JOIN model_entity_bundles rel_bundle ON rel_bundle.entity_table='" + BASE_TABLES[view.base] + "' AND rel_bundle.entity_id=v.id");
    joins.push("LEFT JOIN model_content_types rel_bundle_type ON rel_bundle_type.id=rel_bundle.content_type_id");
  }
  return joins.join(" ");
}

function entityBundleAccessSql(base: ViewBase, rules: ViewEntityAccessRule[], user: ViewUser | null | undefined, builder: SqlBuilder): string {
  if (!rules.length) return `NOT EXISTS (
    SELECT 1 FROM model_entity_bundles vb
    LEFT JOIN model_content_types vct ON vct.id=vb.content_type_id
    WHERE vb.entity_table='${BASE_TABLES[base]}' AND vb.entity_id=v.id AND vct.id IS NULL)`;
  const cases = rules.map((rule) => `WHEN ${builder.bind(rule.id)} THEN ${
    rule.compatible ? accessDecisionSql(rule.access, ownerSql(base), user, builder) : "FALSE"
  }`).join(" ");
  return `NOT EXISTS (
    SELECT 1 FROM model_entity_bundles vb
    LEFT JOIN model_content_types vct ON vct.id=vb.content_type_id
    WHERE vb.entity_table='${BASE_TABLES[base]}' AND vb.entity_id=v.id
      AND (vct.id IS NULL OR NOT (CASE vct.id ${cases} ELSE FALSE END)))`;
}

function publicationSql(view: ViewDefinition, user: ViewUser | null | undefined, builder: SqlBuilder): string | null {
  if (view.base === "media") return mediaAccessSql("v", view.access, user, builder);
  if (view.access === "public") return "v.status='publish'";
  // Member-only views never expose drafts. Explicitly private posts remain
  // limited to users who already have the CMS private-content capability.
  if (view.access === "authenticated")
    return user && ROLE_RANK[user.role] >= ROLE_RANK.editor ? "v.status IN ('publish','private')" : "v.status='publish'";
  return null;
}

function normalizeExposedValue(def: ViewFieldDefinition, operator: FilterOperator, value: unknown): unknown {
  if (operator === "in") {
    const values = Array.isArray(value) ? value : String(value ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    const bounded = values.slice(0, 100);
    if (!bounded.every((item) => validTypedScalar(item, def.valueType))) throw new Error(`Filter value is not valid for '${def.field}'.`);
    return bounded;
  }
  if (typeof value === "string" && value.length > 1000) throw new Error("Filter value is too long.");
  if (!validTypedScalar(value, def.valueType)) throw new Error(`Filter value is not valid for '${def.field}'.`);
  return value;
}

function whereSql(view: ViewDefinition, fieldMap: Map<string, ViewFieldDefinition>, exposed: Record<string, unknown>, user: ViewUser | null | undefined, entityAccess: ViewEntityAccessRule[], builder: SqlBuilder): string {
  const predicates: string[] = [entityBundleAccessSql(view.base, entityAccess, user, builder)];
  const publication = publicationSql(view, user, builder);
  if (publication) predicates.push(`(${publication})`);
  for (const filter of view.filters) {
    const def = fieldMap.get(filter.field);
    if (!def) throw new Error(`Unknown filter field '${filter.field}'.`);
    let value = filter.value;
    // This is the security boundary: query parameters may replace only a
    // filter explicitly marked exposed. Fixed filters always keep their value.
    const hasOverride = Object.prototype.hasOwnProperty.call(exposed, filter.field);
    if (filter.exposed && filter.operator !== "empty" && hasOverride) {
      value = normalizeExposedValue(def, filter.operator, exposed[filter.field]);
    }
    if (filter.exposed && filter.operator !== "empty" && !hasOverride &&
      (value === undefined || (filter.operator === "in" && Array.isArray(value) && value.length === 0))) continue;
    const predicate = def.kind === "custom"
      ? customFilterSql(def, view.base, filter.operator, value, user, builder)
      : comparisonSql(def.sql!, filter.operator, value, builder);
    predicates.push(`(${predicate})`);
  }
  return predicates.length ? `WHERE ${predicates.join(" AND ")}` : "";
}

function normalizePage(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(MAX_PAGE, Math.max(1, Math.floor(number)));
}

export interface ViewQueryPlan {
  selectSql: string;
  countSql: string;
  params: unknown[];
  countParams: unknown[];
  page: number;
  perPage: number;
  columns: Array<{ field: string; label: string; kind: ViewFieldDefinition["kind"]; field_type: ViewFieldDefinition["valueType"] }>;
  exposedFilters: Array<{ field: string; label: string; operator: FilterOperator; kind: ViewFieldDefinition["kind"] }>;
}

/** Pure compiler used by the executor and by DB-free safety tests. */
export function buildViewQuery(view: DcView, catalog: ViewFieldDefinition[], opts: { page?: unknown; exposed?: Record<string, unknown>; user?: ViewUser | null; entityAccess?: ViewEntityAccessRule[] } = {}): ViewQueryPlan {
  const denied = viewAccessDecision(view, opts.user ?? null);
  if (denied) throw new ViewAccessError(denied.status, denied.message);
  const executable: ViewDefinition = { ...view, fields: view.fields.length ? view.fields : defaultFields(view.base) };
  const check = validateView(executable, catalog);
  if (!check.ok) throw new Error(check.message);
  const definition = check.value;
  const fieldMap = new Map(catalog.map((field) => [field.field, field]));
  const selected = effectiveFields(definition, catalog);
  if (selected.some((field) => !field)) throw new Error("Unknown selected field.");
  const used = [...definition.fields, ...definition.filters, ...definition.sorts];
  const relations = new Set(used.map((item) => fieldMap.get(item.field)?.relation).filter(Boolean) as string[]);
  const user = opts.user ?? null;
  const entityAccess = opts.entityAccess ?? [];
  const exposed = isRecord(opts.exposed) ? opts.exposed : {};
  const page = normalizePage(opts.page);
  const perPage = definition.pager.per_page;

  const selectBuilder = new SqlBuilder();
  const columnsSql = definition.fields.map((selection) => {
    const def = fieldMap.get(selection.field)!;
    const expression = def.kind === "custom"
      ? customJsonValueSql(def, definition.base, user, selectBuilder)
      : def.sql!;
    return `${expression} AS "${def.field}"`;
  }).join(",");
  const selectJoins = joinsSql(relations, definition, user, selectBuilder);
  const selectWhere = whereSql(definition, fieldMap, exposed, user, entityAccess, selectBuilder);
  const order = definition.sorts.length
    ? definition.sorts.map((sort) => {
      const def = fieldMap.get(sort.field)!;
      const expression = def.kind === "custom"
        ? customScalarSql(def, definition.base, user, selectBuilder)
        : def.sql!;
      return `${expression} ${sort.direction.toUpperCase()} NULLS LAST`;
    }).join(",")
    : "v.id DESC";
  const limit = selectBuilder.bind(perPage);
  const offset = selectBuilder.bind((page - 1) * perPage);
  const selectSql = `SELECT ${columnsSql} FROM ${BASE_TABLES[definition.base]} v ${selectJoins} ${selectWhere} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`;

  const countBuilder = new SqlBuilder();
  const countJoins = joinsSql(relations, definition, user, countBuilder);
  const countWhere = whereSql(definition, fieldMap, exposed, user, entityAccess, countBuilder);
  const countSql = `SELECT COUNT(DISTINCT v.id) AS c FROM ${BASE_TABLES[definition.base]} v ${countJoins} ${countWhere}`;

  return {
    selectSql,
    countSql,
    params: selectBuilder.params,
    countParams: countBuilder.params,
    page,
    perPage,
    columns: definition.fields.map((selection) => {
      const def = fieldMap.get(selection.field)!;
      return { field: def.field, label: selection.label || def.label, kind: def.kind, field_type: def.valueType };
    }),
    exposedFilters: definition.filters.filter((filter) => filter.exposed).map((filter) => ({
      field: filter.field,
      label: filter.label || fieldMap.get(filter.field)!.label,
      operator: filter.operator,
      kind: fieldMap.get(filter.field)!.kind,
    })),
  };
}

export async function executeView(view: DcView, opts: { page?: unknown; exposed?: Record<string, unknown>; user?: ViewUser | null } = {}): Promise<{
  items: Record<string, unknown>[];
  total: number;
  pages: number;
  page: number;
  per_page: number;
  display: ViewDisplay;
  pager: ViewDefinition["pager"];
  columns: ViewQueryPlan["columns"];
  exposed_filters: ViewQueryPlan["exposedFilters"];
}> {
  const denied = viewAccessDecision(view, opts.user ?? null);
  if (denied) throw new ViewAccessError(denied.status, denied.message);
  const catalog = await getViewFieldCatalog(view.base);
  const entityAccess = await getViewEntityAccessRules(view.base);
  const plan = buildViewQuery(view, catalog, { ...opts, entityAccess });
  const count = await getDb().one(plan.countSql, ...plan.countParams);
  const total = Math.max(0, Number(count?.c || 0));
  const items = await getDb().many(plan.selectSql, ...plan.params);
  return {
    items,
    total,
    pages: Math.max(1, Math.ceil(total / plan.perPage)),
    page: plan.page,
    per_page: plan.perPage,
    display: view.display,
    pager: view.pager,
    columns: plan.columns,
    exposed_filters: plan.exposedFilters,
  };
}

export { parseJson };
