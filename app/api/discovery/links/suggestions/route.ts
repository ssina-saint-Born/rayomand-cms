import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { DiscoveryLinkLockError, generateDiscoverySuggestions, listDiscoverySuggestions } from "@/lib/discovery/links";
import { parseBodyEntityRef, parseEntityRef, parsePagination, parseSuggestionLimit, parseSuggestionStatus } from "@/lib/discovery/links/query";
import { authorizeDiscoveryEntity } from "@/lib/discovery/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  try {
    const params = new URL(req.url).searchParams;
    const source = parseEntityRef(params)!;
    if (!await authorizeDiscoveryEntity(user!, source.kind, source.id, "view")) return fail("Forbidden", 403);
    return ok(await listDiscoverySuggestions({
      source,
      status: parseSuggestionStatus(params.get("status")),
      ...parsePagination(params),
    }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to list Discovery suggestions", 400);
  }
}

export async function POST(req: Request) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 20000);
    const source = parseBodyEntityRef(body);
    const limit = parseSuggestionLimit(body);
    if (!await authorizeDiscoveryEntity(user!, source.kind, source.id, "edit")) return fail("Forbidden", 403);
    return ok(await generateDiscoverySuggestions(source, limit));
  } catch (error) {
    if (error instanceof DiscoveryLinkLockError) return fail(error.message, 409);
    return fail(error instanceof Error ? error.message : "Unable to generate Discovery suggestions", 400);
  }
}
