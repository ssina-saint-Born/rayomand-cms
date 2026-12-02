import { ok, fail, readBody, auth } from "@/lib/api";
import { getView, updateView, deleteView } from "@/lib/modeling/views";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function viewId(value: string): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(_req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = viewId(ctx.params.id);
  if (!id) return fail("Invalid view id.");
  try {
    const view = await getView(id);
    if (!view) return fail("View not found.", 404);
    return ok(view);
  }
  catch (e: any) {
    return fail(e.message);
  }
}

export async function PATCH(req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = viewId(ctx.params.id);
  if (!id) return fail("Invalid view id.");
  try {
    const body = await readBody(req);
    // updateView merges this partial body with the stored definition before
    // validating, so omitted properties retain their existing values.
    const view = await updateView(id, body);
    await invalidateConfigCache();
    return ok(view);
  }
  catch (e: any) {
    return fail(e.message, e.message === "View not found." ? 404 : 400);
  }
}

export async function DELETE(_req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = viewId(ctx.params.id);
  if (!id) return fail("Invalid view id.");
  try {
    await deleteView(id);
    await invalidateConfigCache();
    return ok({ deleted: true });
  }
  catch (e: any) {
    return fail(e.message, e.message === "Invalid view id." ? 400 : 500);
  }
}
