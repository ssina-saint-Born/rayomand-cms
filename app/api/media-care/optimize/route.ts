import { auth, fail, ok, readBody } from "@/lib/api";
import { bulkOptimize, optimizeMedia } from "@/lib/image-optimizer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const body = await readBody(req);
  try {
    if (Number.isInteger(body?.mediaId)) return ok(await optimizeMedia(Number(body.mediaId), { force: !!body.force }));
    return ok(await bulkOptimize({ force: !!body?.force, limit: body?.limit ? Number(body.limit) : undefined }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to optimize media", 400);
  }
}

export async function GET() {
  const { res } = await auth("author");
  if (res) return res;
  return fail("Use POST to run optimization", 405);
}
