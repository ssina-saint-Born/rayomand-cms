import { getMediaTranslations, createMediaTranslation, setMediaLanguage, getMedia, canManageMedia, canViewMedia, invalidateMediaCache } from "@/lib/media";
import { getLanguages } from "@/lib/languages";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/content/media/:id/translations  -> siblings + languages
// POST /api/content/media/:id/translations   -> { lang, title?, alt?, caption? } create, or { set_lang } to assign
export async function GET(_req: Request, { params }: { params: { id: string } }) {
    const { user, res } = await auth("author");
    if (res) return res;
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) return fail("Invalid id");
    const source = await getMedia(id);
    if (!source) return fail("Not found", 404);
    if (!canViewMedia(user!, source)) return fail("Forbidden", 403);
    return ok({
        siblings: (await getMediaTranslations(id)).filter((media) => canViewMedia(user!, media)),
        languages: await getLanguages(false),
    });
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
    const { user, res } = await auth("author");
    if (res) return res;
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) return fail("Invalid id");
    const source = await getMedia(id);
    if (!source) return fail("Not found", 404);
    if (!canManageMedia(user!, source) || !canViewMedia(user!, source)) return fail("Forbidden", 403);
    const body = await readBody(req);
    if (body.set_lang !== undefined) {
        try {
            await setMediaLanguage(id, String(body.set_lang));
            await invalidateMediaCache();
            return ok({ updated: true });
        } catch (error: any) {
            return fail(error?.message || "Invalid language.");
        }
    }
    const lang = String(body.lang || "");
    if (!lang) return fail("lang is required");
    const result = await createMediaTranslation(id, lang, {
        title: body.title !== undefined ? String(body.title) : undefined,
        alt: body.alt !== undefined ? String(body.alt) : undefined,
        caption: body.caption !== undefined ? String(body.caption) : undefined,
    });
    if ("error" in result) return fail(result.error, 400);
    await invalidateMediaCache();
    return ok(result, 201);
}
