import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { getDiscoverySettings, saveDiscoverySettings } from "@/lib/discovery/settings";
import type { DiscoveryBotPolicy } from "@/lib/discovery/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("editor");
  if (res) return res;
  return ok((await getDiscoverySettings()).robots.bots);
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req) as DiscoveryBotPolicy;
    const current = await getDiscoverySettings();
    const bots = { ...current.robots.bots };
    for (const key of Object.keys(bots) as Array<keyof DiscoveryBotPolicy>) {
      if (body[key] !== undefined) {
        if (body[key] !== "allow" && body[key] !== "block") return fail("Invalid bot policy", 400);
        bots[key] = body[key];
      }
    }
    await saveDiscoverySettings({ robots: { ...current.robots, bots } });
    return ok(bots);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Invalid bot policy", 400);
  }
}
