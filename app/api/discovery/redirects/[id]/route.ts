import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { createOrUpdateDiscoveryRedirect } from "@/lib/discovery/redirects/service";
import { deleteRedirect } from "@/lib/discovery/store";
import type { DiscoveryRedirect } from "@/lib/discovery/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return fail("Invalid redirect", 400);
  try {
    const body = await readDiscoveryBody(req) as DiscoveryRedirect;
    const saved = await createOrUpdateDiscoveryRedirect({ ...body, id });
    invalidateDiscovery("routing");
    invalidateDiscovery("sitemap");
    return ok(saved);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to update redirect", 400);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return fail("Invalid redirect", 400);
  await deleteRedirect(id);
  invalidateDiscovery("routing");
  invalidateDiscovery("sitemap");
  return ok({ deleted: true });
}
