import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { listPlans, savePlan } from "@/lib/discovery/store";
import { validatePlan } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("editor");
  if (res) return res;
  return ok(await listPlans());
}

export async function POST(req: Request) {
  const { res, user } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const saved = await savePlan(validatePlan(await readDiscoveryBody(req), user!.id));
    invalidateDiscovery("all");
    return ok(saved, 201);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save content plan", 400);
  }
}
