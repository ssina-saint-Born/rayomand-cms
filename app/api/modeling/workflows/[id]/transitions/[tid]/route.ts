import { ok, fail, readBody, auth } from "@/lib/api";
import { updateTransition, deleteTransition } from "@/lib/modeling/workflows";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: { id: string; tid: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const transition = await updateTransition(Number(params.id), Number(params.tid), await readBody(req));
    await invalidateConfigCache();
    return ok(transition);
  }
  catch (e: any) {
    return fail(e.message);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string; tid: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    await deleteTransition(Number(params.id), Number(params.tid));
    await invalidateConfigCache();
    return ok({ deleted: true });
  }
  catch (e: any) {
    return fail(e.message);
  }
}