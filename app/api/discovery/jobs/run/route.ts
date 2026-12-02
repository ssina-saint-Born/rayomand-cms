import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { runDiscoveryJobs } from "@/lib/discovery/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 4096);
    const limit = Number(body.limit ?? 5);
    const result = await runDiscoveryJobs(limit);
    return ok({ ...result, authorization: "administrator" });
  } catch {
    return fail("Discovery worker failed.", 500);
  }
}
