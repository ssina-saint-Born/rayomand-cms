import { parseFile, applyImport } from "@/lib/translation-import";
import { getDb, now } from "@/lib/db";
import { ok, fail, auth } from "@/lib/api";
import { getLanguage } from "@/lib/languages";
import { canAuthorInLanguage } from "@/lib/language-access";
import { isAdmin } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/content/translations/import
//   multipart: file=<xlf|po>, lang=<target slug>, apply=1|0
// Without apply=1 the file is parsed and a preview is returned; with it the
// translations are written and the preview is also returned.
export async function POST(req: Request) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return fail("No file uploaded");
    const text = await file.text();
    const { format, parsed } = parseFile(file.name, text);
    if (!parsed.entries.length)
        return fail("No translatable entries were found in the file.");

    const overrideTarget = form.get("lang") ? String(form.get("lang")) : undefined;
    const apply = form.get("apply") === "1";
    const preview = {
        format,
        sourceLang: parsed.sourceLang,
        targetLang: overrideTarget || parsed.targetLang,
        count: parsed.entries.length,
        sample: parsed.entries.slice(0, 50).map((e) => ({ ref: e.ref, source: e.source, target: e.target })),
    };

    if (!apply) return ok({ ...preview, applied: false });

    const targetSlug = String(preview.targetLang || "").split(/[_-]/)[0].toLowerCase();
    const target = await getLanguage(targetSlug);
    if (!target?.active) return fail("Unknown target language", 400);
    if (!await canAuthorInLanguage(user!.id, isAdmin(user!), targetSlug)) return fail("Forbidden", 403);
    const result = await applyImport(parsed, overrideTarget, user!);
    await getDb().execute(
        "INSERT INTO translation_imports (filename,format,source_lang,target_lang,entries,status,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        file.name, format, parsed.sourceLang, preview.targetLang, JSON.stringify(parsed.entries), "applied", now(),
    );
    return ok({ ...preview, applied: true, result });
}
