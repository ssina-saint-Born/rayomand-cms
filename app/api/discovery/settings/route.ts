import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { getDiscoverySettings, saveDiscoverySettings } from "@/lib/discovery/settings";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  return ok(await getDiscoverySettings());
}

export async function POST(req: Request) {
  const { res, user } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req);
    return ok(await saveDiscoverySettings(body));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Invalid settings", 400);
  }
}
