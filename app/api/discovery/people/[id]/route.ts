import { auth, fail, ok } from "@/lib/api";
import { isAdmin } from "@/lib/auth";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { getPerson, savePerson } from "@/lib/discovery/store";
import { discoveryId, validatePerson } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const id = discoveryId(params.id);
  if (!isAdmin(user!) && user!.id !== id) return fail("Forbidden", 403);
  return ok(await getPerson(id));
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  const id = discoveryId(params.id);
  if (!isAdmin(user!) && user!.id !== id) return fail("Forbidden", 403);
  try {
    const saved = await savePerson(validatePerson(await readDiscoveryBody(req), id));
    invalidateDiscovery("all", `user:${id}`);
    return ok(saved);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save person profile", 400);
  }
}
