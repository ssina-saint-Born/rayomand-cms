import { getUserLanguageScope, setUserLanguageScope } from "@/lib/language-access";
import { getLanguages } from "@/lib/languages";
import { getDb } from "@/lib/db";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET   /api/content/users/:id/languages
// PATCH /api/content/users/:id/languages  { scope: [{ language_slug, can_translate }] }
export async function GET(_req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    const user = await getDb().one("SELECT id,username,display_name FROM users WHERE id=$1", id);
    if (!user) return fail("User not found", 404);
    return ok({
        user,
        languages: await getLanguages(false),
        scope: await getUserLanguageScope(id),
    });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
    const { res } = await auth("administrator");
    if (res) return res;
    const id = Number(params.id);
    const body = await readBody(req);
    const scope = Array.isArray(body.scope)
        ? body.scope
            .filter((s: any) => s && s.language_slug)
            .map((s: any) => ({ language_slug: String(s.language_slug), can_translate: s.can_translate ? 1 : 0 }))
        : [];
    await setUserLanguageScope(id, scope);
    return ok({ scope: await getUserLanguageScope(id) });
}
