import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { parseDiscoveryCsv } from "@/lib/discovery/redirects/csv";
import { importDiscoveryRedirects } from "@/lib/discovery/redirects/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 2 * 1024 * 1024);
    if (typeof body.csv !== "string") return fail("CSV content is required", 400);
    const result = await importDiscoveryRedirects(parseDiscoveryCsv(body.csv));
    invalidateDiscovery("routing");
    invalidateDiscovery("sitemap");
    return ok(result);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to import redirects", 400);
  }
}
