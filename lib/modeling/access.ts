import { getDb } from "../db";
import { canPublish } from "../auth";
import { ROLE_RANK, type Role, type User } from "../types";
import { getContentType, type DcContentType } from "./contentTypes";
import { entityTypeForTable, resolveBundleEntityType } from "./entityTypes";

export type EntityAccessAction = "view" | "create" | "edit" | "delete";
export type FieldAccessAction = "view" | "edit";

export interface AccessRules {
  view_roles?: Role[];
  edit_roles?: Role[];
  create_roles?: Role[];
  delete_roles?: Role[];
  owner_view?: boolean;
  owner_edit?: boolean;
  owner_delete?: boolean;
}

export interface ParsedAccessRules extends AccessRules {
  configured: boolean;
  valid: boolean;
}

export interface EntityAccessOptions {
  access?: unknown;
  ownerUserId?: number | null;
  exists?: boolean;
}

export interface FieldAccessOptions {
  access?: unknown;
  entityOwnerUserId?: number | null;
  entityExists?: boolean;
}

export interface TransitionPermissionInput {
  user: User | null;
  minRole: string;
  entityOwnerUserId?: number | null;
  entityAccess?: unknown;
  entityExists?: boolean;
  destinationPublished?: boolean;
}

const ACTIONS: EntityAccessAction[] = ["view", "create", "edit", "delete"];
const ROLE_KEYS = new Set(["view_roles", "edit_roles", "create_roles", "delete_roles", "roles", "owner", "owners", "owner_view", "owner_edit", "owner_delete"]);
const KNOWN_ROLES = new Set<string>(Object.keys(ROLE_RANK));

function isRole(value: unknown): value is Role {
  return typeof value === "string" && KNOWN_ROLES.has(value);
}

function roleList(value: unknown): Role[] | null {
  if (!Array.isArray(value) || value.some((role) => !isRole(role))) return null;
  return Array.from(new Set(value)) as Role[];
}

/**
 * Content-type and field access columns contain JSON objects. Empty objects keep
 * the CMS's existing manager/owner conventions; a non-empty malformed object is
 * rejected closed rather than silently broadening access.
 */
export function parseAccessRules(raw: unknown): ParsedAccessRules {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); }
    catch { return { configured: true, valid: false }; }
  }
  if (value == null || value === "") return { configured: false, valid: true };
  if (typeof value !== "object" || Array.isArray(value)) return { configured: true, valid: false };
  const source = value as Record<string, unknown>;
  const keys = Object.keys(source);
  if (!keys.length) return { configured: false, valid: true };
  if (keys.some((key) => !ROLE_KEYS.has(key))) return { configured: true, valid: false };

  const out: ParsedAccessRules = { configured: true, valid: true };
  const nested = source.roles && typeof source.roles === "object" && !Array.isArray(source.roles)
    ? source.roles as Record<string, unknown>
    : null;
  if (source.roles !== undefined && !nested && !roleList(source.roles)) return { configured: true, valid: false };
  if (nested && Object.keys(nested).some((key) => key === "roles" || !ROLE_KEYS.has(key))) return { configured: true, valid: false };

  // Parse the broad owner flag first so an explicit owner_view/edit/delete
  // setting always wins, regardless of property order.
  const owner = source.owner !== undefined ? source.owner : source.owners !== undefined ? source.owners : nested?.owner !== undefined ? nested.owner : nested?.owners;
  if (owner !== undefined) {
    if (typeof owner !== "boolean") return { configured: true, valid: false };
    out.owner_view = owner;
    out.owner_edit = owner;
    out.owner_delete = owner;
  }

  for (const action of ACTIONS) {
    const key = `${action}_roles` as const;
    const candidate = source[key] !== undefined ? source[key] : nested?.[key] !== undefined ? nested[key] : action === "view" && Array.isArray(source.roles) ? source.roles : undefined;
    if (candidate !== undefined) {
      const roles = roleList(candidate);
      if (!roles) return { configured: true, valid: false };
      out[key] = roles;
    }
  }
  for (const action of ["view", "edit", "delete"] as const) {
    const key = `owner_${action}` as const;
    const candidate = source[key] !== undefined ? source[key] : nested?.[key];
    if (candidate !== undefined) {
      if (typeof candidate !== "boolean") return { configured: true, valid: false };
      out[key] = candidate;
    }
  }
  return out;
}

export function roleAtLeast(role: string | null | undefined, minimum: string): boolean {
  if (!isRole(role) || !isRole(minimum)) return false;
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function isManager(user: User | null | undefined): boolean {
  return roleAtLeast(user?.role, "editor");
}

function rolesAllow(user: User, allowed: Role[] | undefined): boolean {
  return !!allowed && allowed.some((role) => roleAtLeast(user.role, role));
}

export function canAccessEntity(user: User | null, action: EntityAccessAction, options: EntityAccessOptions = {}): boolean {
  if (options.exists === false || !user) return false;
  const rules = parseAccessRules(options.access);
  if (!rules.valid) return false;
  if (isManager(user)) return true;
  const roleKey = `${action}_roles` as const;
  if (rolesAllow(user, rules[roleKey])) return true;
  const owner = options.ownerUserId;
  const ownerAllowed = action === "create" ? false : owner != null && Number(owner) === Number(user.id);
  if (!ownerAllowed) return false;
  if (action === "view") return rules.owner_view !== false;
  if (action === "edit") return rules.owner_edit !== false;
  return rules.owner_delete !== false;
}

export function canAccessField(user: User | null, action: FieldAccessAction, options: FieldAccessOptions = {}): boolean {
  if (options.entityExists === false || !user) return false;
  const rules = parseAccessRules(options.access);
  if (!rules.valid) return false;
  if (isManager(user)) return true;
  const roleKey = action === "view" ? "view_roles" : "edit_roles";
  if (rolesAllow(user, rules[roleKey])) return true;
  const owner = options.entityOwnerUserId;
  return owner != null && Number(owner) === Number(user.id) && rules[`owner_${action}`] !== false;
}

/** A transition always requires entity edit access, its workflow min_role, and canPublish for published destinations. */
export function canTransition(input: TransitionPermissionInput): boolean {
  if (!input.user || input.entityExists === false) return false;
  if (!canAccessEntity(input.user, "edit", { access: input.entityAccess, ownerUserId: input.entityOwnerUserId, exists: input.entityExists })) return false;
  if (!roleAtLeast(input.user.role, input.minRole)) return false;
  if (input.destinationPublished && !canPublish(input.user)) return false;
  return true;
}

export interface EntityAccessContext {
  entityTable: string;
  entityId: number;
  contentTypeId: number | null;
  contentType: DcContentType | null;
  row: Record<string, any> | null;
  ownerUserId: number | null;
  bundleMismatch: boolean;
}

function ownerForRow(table: string, row: Record<string, any> | null): number | null {
  if (!row) return null;
  const value = table === "posts" ? row.author_id : table === "products" ? row.user_id ?? row.author_id : table === "media" ? row.uploaded_by : null;
  return value == null ? null : Number(value);
}

/** Resolve the entity row, its owning user, and the access policy of its bundle. Table names come from the static entity registry. */
export async function getEntityAccessContext(entityTable: string, entityId: number, contentTypeId?: number | null): Promise<EntityAccessContext> {
  const et = entityTypeForTable(entityTable);
  if (!et.table || !Number.isInteger(entityId) || entityId <= 0) {
    return { entityTable, entityId, contentTypeId: contentTypeId ?? null, contentType: null, row: null, ownerUserId: null, bundleMismatch: false };
  }
  const db = getDb();
  const row = await db.one(`SELECT * FROM ${et.table} WHERE ${et.idKey}=$1`, entityId) as Record<string, any> | undefined;
  const bundle = await db.one("SELECT content_type_id FROM model_entity_bundles WHERE entity_table=$1 AND entity_id=$2", entityTable, entityId) as { content_type_id: number } | undefined;
  const resolvedContentTypeId = bundle ? Number(bundle.content_type_id) : contentTypeId ?? null;
  const contentType = resolvedContentTypeId ? await getContentType(resolvedContentTypeId) : null;
  const bundleMismatch = (!!bundle && contentTypeId != null && Number(bundle.content_type_id) !== Number(contentTypeId))
    || (!!bundle && !contentType)
    || (!!contentType && resolveBundleEntityType(contentType).table !== et.table);
  return {
    entityTable,
    entityId,
    contentTypeId: resolvedContentTypeId,
    contentType,
    row: row || null,
    ownerUserId: ownerForRow(entityTable, row || null),
    bundleMismatch,
  };
}

/**
 * Public reads preserve the legacy behavior of entities without a configured
 * ACL. Once a bundle configures access, anonymous readers are denied and
 * authenticated readers must satisfy the same entity view policy as the CMS.
 * Malformed or mismatched bundle configuration always fails closed.
 */
export function canViewEntity(
  user: User | null,
  context: Pick<EntityAccessContext, "contentType" | "ownerUserId" | "bundleMismatch">,
): boolean {
  if (context.bundleMismatch) return false;
  if (!context.contentType) return true;
  const rules = parseAccessRules(context.contentType.access);
  if (!rules.valid) return false;
  if (!rules.configured) return true;
  return canAccessEntity(user, "view", {
    access: context.contentType.access,
    ownerUserId: context.ownerUserId,
    exists: true,
  });
}

export async function assertEntityAccess(user: User | null, action: EntityAccessAction, context: EntityAccessContext): Promise<void> {
  if (!context.row) throw new Error("Not found");
  if (context.bundleMismatch) throw new Error("Forbidden");
  if (!canAccessEntity(user, action, { access: context.contentType?.access, ownerUserId: context.ownerUserId, exists: true })) {
    throw new Error("Forbidden");
  }
}

export async function assertFieldAccess(user: User | null, action: FieldAccessAction, access: unknown, context: EntityAccessContext): Promise<void> {
  if (!context.row || context.bundleMismatch) throw new Error("Forbidden");
  if (!canAccessField(user, action, { access, entityOwnerUserId: context.ownerUserId, entityExists: true })) {
    throw new Error("Forbidden");
  }
}
