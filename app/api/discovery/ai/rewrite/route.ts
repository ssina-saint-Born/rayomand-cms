import { auth, fail, ok } from "@/lib/api";
import { DiscoveryAiError, generateDiscoveryRewrite } from "@/lib/discovery/ai";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { discoveryKind } from "@/lib/discovery/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 4096);
    if (body.consent !== true) return fail("Explicit consent is required for each Discovery AI request.", 403);
    const kind = discoveryKind(String(body.kind || ""));
    const id = Number(body.id);
    const mode = String(body.mode || "");
    if (!kind || !Number.isSafeInteger(id) || id <= 0) return fail("Invalid Discovery entity.", 400);
    if (mode !== "rewrite" && mode !== "summarize") return fail("Invalid rewrite mode.", 400);
    return ok(await generateDiscoveryRewrite(user!, kind, id, mode));
  } catch (error) {
    const status = error instanceof DiscoveryAiError ? error.status : 400;
    return fail(error instanceof DiscoveryAiError ? error.message : "Unable to generate Discovery AI rewrite.", status);
  }
}
