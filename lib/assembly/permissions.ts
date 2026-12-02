import type { User } from "@/lib/types";
import { getDb } from "@/lib/db";
import { ACCESS_PRESETS, ASSEMBLY_GROUP_CANS, type AssemblyAccessLevel, type AssemblyForumCan, type AssemblyGroupCan } from "./types";

export interface AssemblyViewer {
  id: number;
  role: string;
  groupIds: number[];
  isGuest: boolean;
}

function parsePermissions(value: unknown): Record<string, any> {
  if (typeof value === "string") {
    try { return JSON.parse(value) || {}; } catch { return {}; }
  }
  return value && typeof value === "object" ? value as Record<string, any> : {};
}

function accessLevel(value: any): AssemblyAccessLevel | null {
  const candidate = value && typeof value === "object" ? value.access : value;
  return typeof candidate === "string" && Object.prototype.hasOwnProperty.call(ACCESS_PRESETS, candidate)
    ? candidate as AssemblyAccessLevel
    : null;
}

export function viewerFromUser(user: User | null): AssemblyViewer {
  if (!user) return { id: 0, role: "guest", groupIds: [4], isGuest: true };
  const role = String((user as any).role || "subscriber");
  const primary = role === "administrator" ? 1 : role === "editor" ? 2 : role === "customer" ? 5 : 3;
  return { id: Number(user.id), role, groupIds: [primary], isGuest: false };
}

export async function viewerGroupIds(viewer: AssemblyViewer): Promise<number[]> {
  if (!viewer.id) return [4];
  const profile = await getDb().one("SELECT status,group_id,secondary_group_ids FROM ry_assembly_profiles WHERE user_id=$1", viewer.id);
  if (!profile) return viewer.groupIds;
  if (profile.status !== "active" && viewer.role !== "administrator") return [];
  const secondary = String(profile.secondary_group_ids || "").split(",").map(Number).filter(Boolean);
  return Array.from(new Set([Number(profile.group_id), ...secondary]));
}

export async function groupCan(viewer: AssemblyViewer, can: AssemblyGroupCan): Promise<boolean> {
  if (viewer.role === "administrator") return true;
  const ids = await viewerGroupIds(viewer);
  if (!ids.length) return false;
  const rows = await getDb().many(`SELECT id,cans FROM ry_assembly_groups WHERE id = ANY($1::int[])`, ids);
  return rows.some((row) => {
    const cans = typeof row.cans === "string" ? JSON.parse(row.cans) : row.cans || {};
    return cans[can] === true;
  });
}

export async function forumAccessLevel(viewer: AssemblyViewer, forum: any): Promise<AssemblyAccessLevel> {
  if (viewer.role === "administrator") return "full";
  const permissions = parsePermissions(forum?.permissions);
  if (viewer.isGuest) {
    // Guest posting settings are enforced by the caller. Here we only resolve
    // the forum's configured guest preset, falling back to read-only access.
    const configured = [permissions["4"], permissions.guest, permissions.guests, forum?.guest_access, forum?.guestAccess];
    for (const candidate of configured) {
      const level = accessLevel(candidate);
      if (level) return level;
    }
    return "read";
  }
  const ids = await viewerGroupIds(viewer);
  if (!ids.length) return "blocked";
  let level: AssemblyAccessLevel = "standard";
  for (const id of ids) {
    const candidate = permissions[String(id)] || permissions[id];
    const resolved = accessLevel(candidate);
    if (resolved) level = resolved;
  }
  return level;
}

export async function forumCan(viewer: AssemblyViewer, forum: any, can: AssemblyForumCan): Promise<boolean> {
  const level = await forumAccessLevel(viewer, forum);
  return ACCESS_PRESETS[level][can] === true;
}

export function visibilityWhere(viewer: AssemblyViewer, alias = ""): { clause: string; values: any[] } {
  const prefix = alias ? `${alias}.` : "";
  if (viewer.role === "administrator") return { clause: "1=1", values: [] };
  if (viewer.isGuest) return { clause: `${prefix}status='approved' AND ${prefix}private=0`, values: [] };
  return {
    clause: `(${prefix}status='approved' AND ${prefix}private=0 OR ${prefix}user_id=$${1})`,
    values: [viewer.id],
  };
}
