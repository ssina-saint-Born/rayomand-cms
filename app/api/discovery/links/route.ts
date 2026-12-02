import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { DiscoveryLinkLockError, listDiscoveryLinks, rebuildDiscoveryLinks } from "@/lib/discovery/links";
import { parseEntityRef, parsePagination } from "@/lib/discovery/links/query";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const params = new URL(req.url).searchParams;
    const entity = parseEntityRef(params, false);
    const direction = params.get("direction") || "all";
    if (direction !== "all" && direction !== "incoming" && direction !== "outgoing") throw new Error("Invalid link direction.");
    if (direction !== "all" && !entity) throw new Error("An entity is required for directional links.");
    return ok(await listDiscoveryLinks({ entity: entity ?? undefined, direction, ...parsePagination(params) }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to list Discovery links", 400);
  }
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    await readDiscoveryBody(req, 20000);
    return ok(await rebuildDiscoveryLinks());
  } catch (error) {
    if (error instanceof DiscoveryLinkLockError) return fail(error.message, 409);
    return fail(error instanceof Error ? error.message : "Unable to rebuild Discovery links", 400);
  }
}
