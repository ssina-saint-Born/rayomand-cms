import { ok, fail, readBody, auth } from "@/lib/api";
import { getLayout, updateLayout, deleteLayout } from "@/lib/modeling/layouts";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function validId(value: string): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("author");
  if (res) return res;
  const id = validId(params.id);
  if (!id) return fail("Invalid id.");
  const layout = await getLayout(id);
  return layout ? ok(layout) : fail("Layout not found.", 404);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = validId(params.id);
  if (!id) return fail("Invalid id.");
  try {
    const layout = await updateLayout(id, await readBody(req));
    await invalidateConfigCache([], ["/", "/studio/layouts"]);
    return ok(layout);
  } catch (error: any) {
    return fail(error?.message || "Invalid layout.", error?.message === "Layout not found." ? 404 : 400);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = validId(params.id);
  if (!id) return fail("Invalid id.");
  const deleted = await deleteLayout(id);
  if (!deleted) return fail("Layout not found.", 404);
  await invalidateConfigCache([], ["/", "/studio/layouts"]);
  return ok({ deleted: true, id });
}
