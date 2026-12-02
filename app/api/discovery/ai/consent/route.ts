import { auth, fail, ok } from "@/lib/api";
import { setDiscoveryAiConsent } from "@/lib/discovery/ai";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 4096);
    if (typeof body.consent !== "boolean") return fail("Consent must be explicit.", 400);
    await setDiscoveryAiConsent(user!.id, body.consent);
    return ok({ consent: body.consent, advisory_only: true });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save Discovery AI consent.", 400);
  }
}
