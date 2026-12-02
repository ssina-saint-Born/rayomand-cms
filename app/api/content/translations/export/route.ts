import { collectEntries, serialize } from "@/lib/translation-formats";
import { getLanguages, getDefaultLanguage } from "@/lib/languages";
import { auth, fail } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/content/translations/export?lang=fa&format=xliff21&strings=1
// Streams a translated file for the given target language. Source is the
// default language unless ?source= is given.
export async function GET(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const url = new URL(req.url);
    const langs = await getLanguages(false);
    const def = await getDefaultLanguage();
    const targetSlug = url.searchParams.get("lang") || "";
    const target = langs.find((l) => l.slug === targetSlug);
    if (!target) return fail("Unknown target language", 400);
    const sourceSlug = url.searchParams.get("source") || def?.slug || "en";
    const source = langs.find((l) => l.slug === sourceSlug);
    if (!source) return fail("Unknown source language", 400);

    const format = (url.searchParams.get("format") || "xliff21") as "xliff12" | "xliff21" | "po";
    const includeStrings = url.searchParams.get("strings") === "1";
    const includeTerms = url.searchParams.get("terms") !== "0";
    const idsParam = url.searchParams.get("ids");
    const objectIds = idsParam ? idsParam.split(",").map(Number).filter(Boolean) : undefined;

    const entries = await collectEntries(source.slug, target.slug, {
        objectIds,
        includeStrings,
        includeTerms,
    });
    const { content, mime, ext } = serialize(entries, format, source.locale || source.slug, target.locale || target.slug);
    const filename = `translations-${source.slug}-to-${target.slug}.${ext}`;
    return new Response(content, {
        status: 200,
        headers: {
            "Content-Type": `${mime}; charset=utf-8`,
            "Content-Disposition": `attachment; filename="${filename}"`,
        },
    });
}
