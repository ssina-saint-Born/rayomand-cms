import { NextResponse } from "next/server";
import { getLanguages } from "@/lib/languages";
import { listSlugTranslations, TRANSLATABLE_KINDS } from "@/lib/slug-translations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/public/slug-map
//   -> { "<lang>": { "<translated segment>": "<canonical segment>" } }
// Read by the edge middleware to reverse translated URL segments back to the
// canonical routes. Public and cacheable: it contains no secrets, only the
// route-word translations the owner entered.
export async function GET() {
    const langs = await getLanguages(true);
    const rows = await listSlugTranslations();
    const byLang: Record<string, Record<string, string>> = {};
    const slugById: Record<number, string> = {};
    const canonicalSources = new Set(TRANSLATABLE_KINDS.map((kind) => kind.source));
    for (const l of langs) {
        slugById[l.id] = l.slug;
        byLang[l.slug] = Object.create(null);
    }
    for (const r of rows) {
        const lang = slugById[r.language_id];
        if (!lang || !r.translation || !canonicalSources.has(r.source) || /[\/\\?#\u0000-\u001f]/.test(r.translation)) continue;
        (byLang[lang] ||= {})[r.translation] = r.source;
    }
    return NextResponse.json(byLang, { headers: { "Cache-Control": "public, max-age=60" } });
}
