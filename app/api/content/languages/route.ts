import { getLanguages, createLanguage, ensureDefaultLanguage } from "@/lib/languages";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    await ensureDefaultLanguage();
    return ok(await getLanguages(false));
}

export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res) return res;
    const body = await readBody(req);
    if (!body.name || !body.slug) return fail("Name and slug are required");
    const lang = await createLanguage({
        name: String(body.name),
        slug: String(body.slug),
        locale: body.locale ? String(body.locale) : undefined,
        is_rtl: !!body.is_rtl,
        flag_code: body.flag_code ? String(body.flag_code) : "",
    });
    return ok(lang, 201);
}
