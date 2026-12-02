import { getLanguages, createLanguage, getDefaultLanguage, ensureDefaultLanguage } from "@/lib/languages";
import { setOption } from "@/lib/options";
import { createTranslation } from "@/lib/translations";
import { getDb } from "@/lib/db";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/content/languages/wizard  -> current multilingual configuration
// POST /api/content/languages/wizard  -> apply the wizard steps in one pass
export async function GET() {
    const { res } = await auth("administrator");
    if (res) return res;
    await ensureDefaultLanguage();
    return ok({
        languages: await getLanguages(false),
        default: (await getDefaultLanguage())?.slug || "",
        configured: (await getDb().one("SELECT value FROM options WHERE name='multilingual_wizard_done'"))?.value === "1",
    });
}

interface WizardBody {
    languages?: Array<{ name: string; slug: string; locale?: string; is_rtl?: boolean; flag_code?: string }>;
    default_language?: string;
    force_lang?: number;
    hide_default?: boolean;
    browser_detect?: boolean;
    media_support?: boolean;
    create_home_translations?: boolean;
}

export async function POST(req: Request) {
    const { user, res } = await auth("administrator");
    if (res) return res;
    const body = (await readBody(req)) as WizardBody;

    // 1) Create any requested languages that do not exist yet.
    const existing = await getLanguages(false);
    const existingSlugs = new Set(existing.map((l) => l.slug));
    const created: string[] = [];
    for (const l of body.languages || []) {
        if (!l?.slug || existingSlugs.has(l.slug)) continue;
        await createLanguage({
            name: l.name || l.slug,
            slug: l.slug,
            locale: l.locale,
            is_rtl: !!l.is_rtl,
            flag_code: l.flag_code || "",
        });
        created.push(l.slug);
    }

    // 2) URL + behavior settings.
    if (body.default_language) await setOption("default_language", body.default_language);
    if (body.force_lang !== undefined) await setOption("force_lang", Number(body.force_lang));
    if (body.hide_default !== undefined) await setOption("hide_default", body.hide_default ? "1" : "0");
    if (body.browser_detect !== undefined) await setOption("browser_detect", body.browser_detect ? "1" : "0");
    if (body.media_support !== undefined) await setOption("media_support", body.media_support ? "1" : "0");

    // 3) Optionally duplicate the front page into each other language, so the
    //    site has a starting translation for its home page.
    let homeTranslations = 0;
    if (body.create_home_translations) {
        const frontId = Number((await getDb().one("SELECT value FROM options WHERE name='page_on_front'"))?.value || 0);
        if (frontId) {
            const def = await getDefaultLanguage();
            const others = (await getLanguages(true)).filter((l) => l.slug !== def?.slug);
            for (const l of others) {
                const r = await createTranslation(frontId, l.slug, user!, { copyContent: true, copyMeta: true, publish: true });
                if ("id" in r) homeTranslations++;
            }
        }
    }

    await setOption("multilingual_wizard_done", "1");
    return ok({ created, homeTranslations, languages: await getLanguages(false) });
}
