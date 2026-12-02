import { auth, fail, ok } from "@/lib/api";
import { DiscoveryIndexNowError, enqueueIndexNowUrls, getIndexNowStatus } from "@/lib/discovery/indexnow";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    return ok(await getIndexNowStatus());
  } catch {
    return fail("Unable to load IndexNow status.", 500);
  }
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 32_768);
    const urls = Array.isArray(body.urls) ? body.urls : [body.url];
    if (urls.some((url: unknown) => typeof url !== "string")) return fail("IndexNow URLs must be strings.", 400);
    const job = await enqueueIndexNowUrls(urls);
    return ok({ queued: true, job_id: job.id, throttle_seconds: 120 }, 202);
  } catch (error) {
    const status = error instanceof DiscoveryIndexNowError ? error.status : 400;
    return fail(error instanceof DiscoveryIndexNowError ? error.message : "Unable to queue IndexNow submission.", status);
  }
}
