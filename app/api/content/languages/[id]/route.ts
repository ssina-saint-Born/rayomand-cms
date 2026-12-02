import { updateLanguage, deleteLanguage, getLanguages } from "@/lib/languages";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    if (!id) return fail("Invalid id");
    const body = await readBody(req);
    await updateLanguage(id, body);
    const all = await getLanguages(false);
    return ok(all.find((l) => l.id === id) || null);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    if (!id) return fail("Invalid id");
    const result = await deleteLanguage(id);
    if (!result.ok) return fail(result.reason || "Cannot delete", 400);
    return ok({ deleted: true, id });
}
