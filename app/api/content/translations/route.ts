import { getPostTranslations } from "@/lib/languages";
import { createTranslation, duplicatePost, bulkTranslate, syncTranslations, authorizeTranslation } from "@/lib/translations";
import { ok, fail, readBody, auth } from "@/lib/api";
import { canManage } from "@/lib/auth";
import { canViewEntity, getEntityAccessContext, parseAccessRules } from "@/lib/modeling/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/content/translations?post_id=N   -> siblings of one post
// POST /api/content/translations             -> create / duplicate / sync / bulk
export async function GET(req: Request) {
    const { user, res } = await auth("contributor");
    if (res) return res;
    const url = new URL(req.url);
    const postId = Number(url.searchParams.get("post_id"));
    if (!postId) return fail("post_id is required");
    const access = await authorizeTranslation(user!, postId);
    if (!access.ok) return fail(access.error, access.status);
    const siblings = await getPostTranslations(postId, user!);
    const visible: typeof siblings = [];
    for (const sibling of siblings) {
        const context = await getEntityAccessContext("posts", sibling.id);
        if (!canViewEntity(user!, context)) continue;
        if (context.contentType && parseAccessRules(context.contentType.access).configured) {
            visible.push(sibling);
            continue;
        }
        if (canManage(user!) || sibling.author_id === user!.id || sibling.status === "publish")
            visible.push(sibling);
    }
    return ok(visible);
}

export async function POST(req: Request) {
    const { user, res } = await auth("contributor");
    if (res) return res;
    const body = await readBody(req);
    const action = String(body.action || "create");

    if (action === "create") {
        const sourceId = Number(body.source_id);
        const targetLang = String(body.lang || "");
        if (!sourceId || !targetLang) return fail("source_id and lang are required");
        const access = await authorizeTranslation(user!, sourceId, targetLang, !!body.publish);
        if (!access.ok) return fail(access.error, access.status);
        const result = await createTranslation(sourceId, targetLang, user!, {
            copyContent: body.copy_content !== false,
            copyMeta: body.copy_meta !== false,
            publish: !!body.publish,
            slug: body.slug ? String(body.slug) : undefined,
            title: body.title ? String(body.title) : undefined,
        });
        if ("error" in result) return fail(result.error, result.status || 400);
        return ok(result, 201);
    }

    if (action === "duplicate") {
        const sourceId = Number(body.source_id);
        if (!sourceId) return fail("source_id is required");
        const result = await duplicatePost(sourceId, user!, body.suffix ? String(body.suffix) : "copy");
        if ("error" in result) return fail(result.error, result.status || 400);
        return ok(result, 201);
    }

    if (action === "sync") {
        const sourceId = Number(body.source_id);
        if (!sourceId) return fail("source_id is required");
        const access = await authorizeTranslation(user!, sourceId);
        if (!access.ok) return fail(access.error, access.status);
        return ok(await syncTranslations(sourceId, user!));
    }

    if (action === "bulk") {
        const ids = Array.isArray(body.source_ids) ? body.source_ids.map(Number).filter(Boolean) : [];
        const targetLang = String(body.lang || "");
        if (!ids.length || !targetLang) return fail("source_ids and lang are required");
        for (const id of ids) {
            const access = await authorizeTranslation(user!, id, targetLang, !!body.publish);
            if (!access.ok) return fail(access.error, access.status);
        }
        return ok(await bulkTranslate(ids, targetLang, user!, {
            copyContent: body.copy_content !== false,
            copyMeta: body.copy_meta !== false,
            publish: !!body.publish,
        }));
    }

    return fail("Unknown action");
}
