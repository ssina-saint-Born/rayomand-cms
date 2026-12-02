import { currentUser, hasRole } from "@/lib/auth";
import { fail } from "@/lib/api";
import { groupCan, viewerFromUser, type AssemblyViewer } from "./permissions";
import type { User } from "@/lib/types";

export async function assemblyViewer(): Promise<{ viewer: AssemblyViewer; user: User | null }> {
  const user = await currentUser();
  return { viewer: viewerFromUser(user), user };
}

export async function requireGroup(can: Parameters<typeof groupCan>[1]): Promise<{
  viewer: AssemblyViewer;
  user: User;
  res?: Response;
}> {
  const { viewer, user } = await assemblyViewer();
  if (!user) return { viewer, user: user!, res: fail("Unauthorized", 401) };
  if (!(await groupCan(viewer, can)) && !hasRole(user, "editor")) return { viewer, user, res: fail("Forbidden", 403) };
  return { viewer, user };
}

export async function requireManageForum(): Promise<{
  viewer: AssemblyViewer;
  user: User;
  res?: Response;
}> {
  const { viewer, user } = await assemblyViewer();
  if (!user) return { viewer, user: user!, res: fail("Unauthorized", 401) };
  const can = await groupCan(viewer, "manage_forums");
  const canSettings = await groupCan(viewer, "manage_settings");
  if (!can && !canSettings && !hasRole(user, "editor")) return { viewer, user, res: fail("Forbidden", 403) };
  return { viewer, user };
}
