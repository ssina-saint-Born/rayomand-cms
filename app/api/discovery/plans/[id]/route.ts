import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { deletePlan, listPlans, savePlan } from "@/lib/discovery/store";
import { discoveryId, validatePlan } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { res, user } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const id = discoveryId(params.id);
    const previous = (await listPlans()).find((plan) => Number(plan.id) === id);
    if (!previous) return fail("Not found", 404);
    const saved = await savePlan(validatePlan(await readDiscoveryBody(req), user!.id, previous));
    invalidateDiscovery("all");
    return ok(saved);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to update content plan", 400);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    await deletePlan(discoveryId(params.id));
    invalidateDiscovery("all");
    return ok({ deleted: true });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to delete content plan", 400);
  }
}
