import { ok } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { searchAssembly, listTags } from "@/lib/assembly/search";
import { accessibleForumIds } from "@/lib/assembly/access";
import { groupCan } from "@/lib/assembly/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { viewer, user } = await assemblyViewer();
  const url = new URL(req.url);
  const q = url.searchParams.get("q") || "";
  if (url.searchParams.get("view") === "tags") return ok(await listTags());
  const moderator = await groupCan(viewer, "moderate_content");
  const forumIds = await accessibleForumIds(viewer, moderator);
  const type = url.searchParams.get("type") || undefined;
  const offset = Number(url.searchParams.get("offset")) || 0;
  return ok(await searchAssembly(q, forumIds, moderator, url.searchParams.get("tag") || undefined, type, offset, user?.id || 0));
}
