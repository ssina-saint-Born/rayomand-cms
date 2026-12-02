import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { createOrUpdateDiscoveryRedirect } from "@/lib/discovery/redirects/service";
import { listRedirects } from "@/lib/discovery/store";
import type { DiscoveryRedirect } from "@/lib/discovery/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("editor");
  if (res) return res;
  return ok(await listRedirects());
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req) as DiscoveryRedirect;
    const saved = await createOrUpdateDiscoveryRedirect(body);
    invalidateDiscovery("routing");
    invalidateDiscovery("sitemap");
    return ok(saved);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save redirect", 400);
  }
}
