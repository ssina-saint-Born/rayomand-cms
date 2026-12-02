import { isAdmin } from "@/lib/auth";
import { canAuthorInLanguage } from "@/lib/language-access";
import { canAccessEntity, getEntityAccessContext } from "@/lib/modeling/access";
import type { User } from "@/lib/types";
import { getDiscoveryEntity } from "./entities";
import type { DiscoveryEntityKind, DiscoveryProfilePatch } from "./types";

const ENTITY_TABLES: Record<DiscoveryEntityKind, string> = {
  post: "posts", page: "posts", product: "products", term: "terms", user: "users",
};

export async function authorizeDiscoveryEntity(
  user: User | null,
  kind: DiscoveryEntityKind,
  id: number,
  action: "view" | "edit",
): Promise<boolean> {
  if (!user) return false;
  const entity = await getDiscoveryEntity(kind, id);
  if (!entity) return false;
  if (isAdmin(user)) return true;
  if (kind === "user") return user.id === id && action === "edit";
  if (entity.language && !(await canAuthorInLanguage(user.id, false, entity.language))) return false;
  const context = await getEntityAccessContext(ENTITY_TABLES[kind], id);
  return canAccessEntity(user, action, {
    access: context.contentType?.access,
    ownerUserId: context.ownerUserId,
    exists: !!context.row,
  });
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validateDiscoveryJson(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 100 && value.every((item) => validateDiscoveryJson(item, depth + 1));
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length <= 100 && keys.every((key) => !/^(__proto__|constructor|prototype)$/i.test(key) && validateDiscoveryJson(value[key], depth + 1));
}

export function validateProfilePatch(input: unknown): DiscoveryProfilePatch {
  if (!isPlainObject(input)) throw new Error("Invalid profile payload.");
  const patch: DiscoveryProfilePatch = {};
  const textFields = [
    "seo_title", "meta_description", "canonical_url", "breadcrumb_title", "social_title",
    "social_description", "social_image", "twitter_title", "twitter_description", "twitter_image", "schema_type",
  ] as const;
  for (const key of textFields) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== "string") throw new Error(`${key} must be a string.`);
      (patch as any)[key] = input[key].slice(0, key === "meta_description" || key.endsWith("description") ? 1000 : key === "schema_type" ? 100 : 2048);
    }
  }
  for (const key of ["canonical_url", "social_image", "twitter_image"] as const) {
    const value = patch[key];
    if (value && !/^https?:\/\//i.test(value) && !value.startsWith("/")) throw new Error(`${key} must be an absolute URL or a local path.`);
  }
  if (input.robots_index !== undefined) {
    if (!["inherit", "index", "noindex"].includes(input.robots_index)) throw new Error("Invalid robots index policy.");
    patch.robots_index = input.robots_index;
  }
  if (input.robots_follow !== undefined) {
    if (typeof input.robots_follow !== "boolean") throw new Error("robots_follow must be a boolean.");
    patch.robots_follow = input.robots_follow;
  }
  if (input.robots_advanced !== undefined) {
    if (!isPlainObject(input.robots_advanced)) throw new Error("Invalid robots directives.");
    const advanced: NonNullable<DiscoveryProfilePatch["robots_advanced"]> = {};
    for (const key of ["noimageindex", "noarchive", "nosnippet"] as const) {
      if (input.robots_advanced[key] !== undefined) {
        if (typeof input.robots_advanced[key] !== "boolean") throw new Error(`${key} must be a boolean.`);
        advanced[key] = input.robots_advanced[key];
      }
    }
    for (const key of ["max_snippet", "max_video_preview"] as const) {
      if (input.robots_advanced[key] !== undefined) {
        const value = Number(input.robots_advanced[key]);
        if (!Number.isInteger(value) || value < -1 || value > 10000) throw new Error(`Invalid ${key}.`);
        advanced[key] = value;
      }
    }
    if (input.robots_advanced.max_image_preview !== undefined) {
      const value = input.robots_advanced.max_image_preview;
      if (value !== "large" && value !== "none" && !(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1))
        throw new Error("Invalid max image preview policy.");
      advanced.max_image_preview = value;
    }
    patch.robots_advanced = advanced;
  }
  if (input.cornerstone !== undefined) {
    if (typeof input.cornerstone !== "boolean") throw new Error("cornerstone must be a boolean.");
    patch.cornerstone = input.cornerstone;
  }
  if (input.stale_after_days !== undefined) {
    patch.stale_after_days = Math.max(1, Math.min(3650, Number(input.stale_after_days) || 180));
  }
  if (input.schema_json !== undefined) {
    if (!validateDiscoveryJson(input.schema_json)) throw new Error("Invalid schema object.");
    patch.schema_json = input.schema_json as Record<string, unknown>;
  }
  return patch;
}

export function discoveryKind(value: string): DiscoveryEntityKind | null {
  return ["post", "page", "product", "term", "user"].includes(value) ? value as DiscoveryEntityKind : null;
}
