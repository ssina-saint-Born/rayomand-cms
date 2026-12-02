import { ok, fail, readBody, auth } from "@/lib/api";
import { listContentTypes, createContentType } from "@/lib/modeling/contentTypes";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  // Authors and contributors need the bundle catalog in the post editor;
  // changing that catalog remains an editor-only operation below.
  const { res } = await auth("contributor");
  if (res) return res;
  return ok(await listContentTypes());
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const contentType = await createContentType(await readBody(req));
    await invalidateConfigCache();
    return ok(contentType, 201);
  }
  catch (e: any) {
    return fail(e.message);
  }
}