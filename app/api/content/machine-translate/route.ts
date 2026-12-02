import { translatePost, translateLanguageStrings, MTError } from "@/lib/machine-translation";
import { getDefaultService } from "@/lib/machine-translation";
import { ok, fail, readBody, auth } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/content/machine-translate
//   { action: "post", source_id, lang, service_id?, publish?, overwrite? }
//   { action: "strings", language_id, service_id?, overwrite? }
export async function POST(req: Request) {
    const { user, res } = await auth("contributor");
    if (res) return res;
    const body = await readBody(req);
    const action = String(body.action || "post");

    let serviceId = Number(body.service_id) || 0;
    if (!serviceId) {
        const def = await getDefaultService();
        if (!def) return fail("No translation provider is configured yet.", 400);
        serviceId = def.id;
    }

    try {
        if (action === "post") {
            const sourceId = Number(body.source_id);
            const lang = String(body.lang || "");
            if (!sourceId || !lang) return fail("source_id and lang are required");
            const result = await translatePost(sourceId, lang, serviceId, user!, {
                publish: !!body.publish,
                overwrite: !!body.overwrite,
            });
            return ok(result);
        }
        if (action === "strings") {
            const { user: stringsUser, res: stringsRes } = await auth("administrator");
            if (stringsRes) return stringsRes;
            const languageId = Number(body.language_id);
            if (!languageId) return fail("language_id is required");
            const result = await translateLanguageStrings(languageId, serviceId, stringsUser!, { overwrite: !!body.overwrite });
            return ok(result);
        }
        return fail("Unknown action");
    }
    catch (e: any) {
        if (e instanceof MTError) return fail(e.message, e.status);
        return fail(e?.message || "Translation failed", 502);
    }
}
