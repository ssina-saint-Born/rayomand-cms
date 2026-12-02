import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { listRepresentations, saveRepresentation } from "@/lib/discovery/store";
import { validateRepresentation } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  return ok(await listRepresentations());
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const saved = await saveRepresentation(validateRepresentation(await readDiscoveryBody(req)));
    invalidateDiscovery("all");
    return ok(saved, 201);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save representation", 400);
  }
}
