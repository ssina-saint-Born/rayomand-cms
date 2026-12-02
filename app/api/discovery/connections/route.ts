import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { listConnections, saveConnection } from "@/lib/discovery/store";
import { validateConnection } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  return ok(await listConnections());
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const saved = await saveConnection(validateConnection(await readDiscoveryBody(req)));
    invalidateDiscovery("all");
    return ok(saved, 201);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save connection", 400);
  }
}
