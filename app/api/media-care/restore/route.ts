import { auth, fail, ok, readBody } from "@/lib/api";
import { deleteGeneratedFormats, restoreMedia } from "@/lib/image-optimizer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const body = await readBody(req);
  if (!Number.isInteger(body?.mediaId)) return fail("mediaId is required");
  try {
    if (body.purgeFormats) return ok({ removed: await deleteGeneratedFormats(Number(body.mediaId)) });
    return ok(await restoreMedia(Number(body.mediaId)));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to restore media", 400);
  }
}
