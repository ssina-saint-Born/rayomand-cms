import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { validateDiscoveryWatcherUrl } from "@/lib/discovery/redirects/watchers";
import { deleteWatcher, saveWatcher } from "@/lib/discovery/store";
import type { DiscoveryWatcher } from "@/lib/discovery/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return fail("Invalid watcher", 400);
  try {
    const body = await readDiscoveryBody(req, 20000) as DiscoveryWatcher;
    await validateDiscoveryWatcherUrl(String(body.url || ""));
    return ok(await saveWatcher({ ...body, id }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to update watcher", 400);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return fail("Invalid watcher", 400);
  await deleteWatcher(id);
  return ok({ deleted: true });
}
