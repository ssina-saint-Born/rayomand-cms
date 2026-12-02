import { ok, fail, readBody, auth } from "@/lib/api";
import { getField, updateField, deleteField } from "@/lib/modeling/fields";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const field = await getField(Number(params.id));
  if (!field) return fail("Field not found.", 404);
  return ok(field);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const field = await updateField(Number(params.id), await readBody(req));
    await invalidateConfigCache();
    return ok(field);
  }
  catch (e: any) {
    return fail(e.message);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    await deleteField(Number(params.id));
    await invalidateConfigCache();
    return ok({ deleted: true, id: Number(params.id) });
  }
  catch (e: any) {
    return fail(e.message);
  }
}