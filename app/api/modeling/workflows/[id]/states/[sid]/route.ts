import { ok, fail, readBody, auth } from "@/lib/api";
import { updateState, deleteState } from "@/lib/modeling/workflows";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: { id: string; sid: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const state = await updateState(Number(params.id), Number(params.sid), await readBody(req));
    await invalidateConfigCache();
    return ok(state);
  }
  catch (e: any) {
    return fail(e.message);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string; sid: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    await deleteState(Number(params.id), Number(params.sid));
    await invalidateConfigCache();
    return ok({ deleted: true });
  }
  catch (e: any) {
    return fail(e.message);
  }
}