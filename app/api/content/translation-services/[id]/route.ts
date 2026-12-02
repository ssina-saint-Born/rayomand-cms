import { getService, updateService, deleteService, publicView, testService, getUsage } from "@/lib/machine-translation";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET    /api/content/translation-services/:id          -> one provider (no secret)
// GET    /api/content/translation-services/:id?test=1   -> test the connection
// PATCH  /api/content/translation-services/:id          -> update
// DELETE /api/content/translation-services/:id          -> remove
export async function GET(req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    const service = await getService(id);
    if (!service) return fail("Provider not found", 404);
    const url = new URL(req.url);
    if (url.searchParams.get("test") === "1") {
        const result = await testService(service);
        return ok(result);
    }
    const usage = await getUsage(id);
    return ok({ ...publicView(service), usage });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    const service = await getService(id);
    if (!service) return fail("Provider not found", 404);
    const body = await readBody(req);
    await updateService(id, {
        name: body.name !== undefined ? String(body.name) : undefined,
        kind: body.kind !== undefined ? (body.kind === "deepl" ? "deepl" : body.kind === "google" ? "google" : "llm") : undefined,
        base_url: body.base_url !== undefined ? String(body.base_url) : undefined,
        api_key: body.api_key !== undefined ? String(body.api_key) : undefined,
        model: body.model !== undefined ? String(body.model) : undefined,
        settings: body.settings && typeof body.settings === "object" ? body.settings : undefined,
        active: body.active !== undefined ? !!body.active : undefined,
        is_default: body.is_default !== undefined ? !!body.is_default : undefined,
    });
    return ok(publicView((await getService(id))!));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    await deleteService(Number(params.id));
    return ok({ deleted: true });
}
