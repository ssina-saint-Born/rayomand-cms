import { ok, fail, readBody, auth } from "@/lib/api";
import { getContentType, updateContentType, deleteContentType } from "@/lib/modeling/contentTypes";
import { listFields } from "@/lib/modeling/fields";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const ct = await getContentType(Number(params.id));
  if (!ct) return fail("Content type not found.", 404);
  return ok({ ...ct, fields: await listFields(ct.id) });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const contentType = await updateContentType(Number(params.id), await readBody(req));
    await invalidateConfigCache();
    return ok(contentType);
  }
  catch (e: any) {
    return fail(e.message);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    await deleteContentType(Number(params.id));
    await invalidateConfigCache();
    return ok({ deleted: true, id: Number(params.id) });
  }
  catch (e: any) {
    return fail(e.message);
  }
}