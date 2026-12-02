import { auth, fail, ok } from "@/lib/api";
import { getDiscoveryAiStatus } from "@/lib/discovery/ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res, user } = await auth("contributor");
  if (res) return res;
  try {
    return ok(await getDiscoveryAiStatus(user!.id));
  } catch {
    return fail("Unable to load Discovery AI status.", 500);
  }
}
