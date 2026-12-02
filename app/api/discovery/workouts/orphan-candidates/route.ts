import { auth, fail, ok } from "@/lib/api";
import { listDiscoveryOrphans } from "@/lib/discovery/links";
import { parsePagination, parseWorkoutFilters } from "@/lib/discovery/links/query";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const params = new URL(req.url).searchParams;
    return ok(await listDiscoveryOrphans({ ...parseWorkoutFilters(params), ...parsePagination(params), candidates: true }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to list Discovery orphan candidates", 400);
  }
}
