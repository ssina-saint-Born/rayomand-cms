import { listSlugTranslations, setSlugTranslation, TRANSLATABLE_KINDS } from "@/lib/slug-translations";
import { getLanguages } from "@/lib/languages";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/content/slug-translations?lang=<id>  -> translations + available kinds
// POST /api/content/slug-translations            -> { language_id, kind, source, translation }
export async function GET(req: Request) {
    const { res } = await auth("administrator");
    if (res) return res;
    const url = new URL(req.url);
    const langId = Number(url.searchParams.get("lang")) || undefined;
    return ok({
        kinds: TRANSLATABLE_KINDS,
        languages: await getLanguages(false),
        translations: await listSlugTranslations(langId),
    });
}

export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res) return res;
    const body = await readBody(req);
    const languageId = Number(body.language_id);
    const kind = String(body.kind || "route");
    const source = String(body.source || "");
    if (!languageId || !source) return fail("language_id and source are required");
    if (!TRANSLATABLE_KINDS.some((entry) => entry.kind === kind && entry.source === source)) return fail("Unknown route slug", 400);
    await setSlugTranslation(languageId, kind, source, String(body.translation || ""));
    return ok({ saved: true });
}
