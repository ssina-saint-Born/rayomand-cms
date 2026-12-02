import { listServices, createService, publicView } from "@/lib/machine-translation";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/content/translation-services   -> list configured providers
// POST /api/content/translation-services   -> add a provider
export async function GET() {
    const { res } = await auth("administrator");
    if (res) return res;
    return ok((await listServices()).map(publicView));
}

export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res) return res;
    const body = await readBody(req);
    if (!body.name) return fail("A provider name is required");
    const kind = body.kind === "deepl" ? "deepl" : body.kind === "google" ? "google" : "llm";
    const service = await createService({
        name: String(body.name),
        kind,
        base_url: body.base_url ? String(body.base_url) : "",
        api_key: body.api_key ? String(body.api_key) : "",
        model: body.model ? String(body.model) : "",
        settings: body.settings && typeof body.settings === "object" ? body.settings : {},
        active: body.active !== false,
        is_default: !!body.is_default,
    });
    return ok(publicView(service), 201);
}
