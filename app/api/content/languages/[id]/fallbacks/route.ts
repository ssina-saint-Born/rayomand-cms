import { getFallbacks, setFallbacks, sanitizeFallbacks } from "@/lib/language-access";
import { getLanguages } from "@/lib/languages";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET   /api/content/languages/:id/fallbacks
// PATCH /api/content/languages/:id/fallbacks  { fallbacks: ["en", ...] }
export async function GET(_req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    return ok({ fallbacks: await getFallbacks(Number(params.id)) });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    const all = await getLanguages(false);
    const self = all.find((l) => l.id === id);
    if (!self) return fail("Language not found", 404);
    const body = await readBody(req);
    const raw = Array.isArray(body.fallbacks) ? body.fallbacks.map(String) : [];
    const cleaned = await sanitizeFallbacks(self.slug, raw);
    await setFallbacks(id, cleaned);
    return ok({ fallbacks: cleaned });
}
