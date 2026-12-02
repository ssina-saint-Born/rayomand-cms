import { getLanguageStrings, setLanguageString, getLanguages } from "@/lib/languages";
import { getDb } from "@/lib/db";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// String translations. The source strings are the interface keys already
// shipped in the app; the admin supplies a per-language translation for any of
// them.
export async function GET(req: Request) {
    const url = new URL(req.url);
    const langId = Number(url.searchParams.get("language_id"));
    if (!langId) return fail("language_id is required");
    return ok(await getLanguageStrings(langId));
}

export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res) return res;
    const body = await readBody(req);
    const langId = Number(body.language_id);
    const source = String(body.source || "");
    if (!langId || !source) return fail("language_id and source are required");
    await setLanguageString(langId, source, String(body.translation || ""), String(body.context || ""));
    return ok({ saved: true });
}

// Collect the distinct source strings the site can translate: the interface
// message catalogue. Exposed so the admin screen can list them without the
// client importing the whole translation table.
export async function PUT() {
    const { res } = await auth("administrator");
    if (res) return res;
    const langs = await getLanguages(false);
    const rows = (await getDb().many(
        "SELECT DISTINCT source FROM language_strings ORDER BY source ASC",
    )) as Array<{ source: string }>;
    return ok({ languages: langs, used: rows.map((r) => r.source) });
}
