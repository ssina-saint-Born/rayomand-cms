import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody } from "@/lib/discovery/http";
import { analyzeDiscoveryContent } from "@/lib/discovery/analysis/analyzer";
import type { DiscoveryAnalyzeInput } from "@/lib/discovery/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("contributor");
  if (res) return res;
  try {
    const body = await readDiscoveryBody(req, 200000) as DiscoveryAnalyzeInput;
    if (typeof body.content !== "string" || body.content.length > 150000) return fail("Content is too large", 400);
    return ok(analyzeDiscoveryContent(body));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to analyze content", 400);
  }
}
