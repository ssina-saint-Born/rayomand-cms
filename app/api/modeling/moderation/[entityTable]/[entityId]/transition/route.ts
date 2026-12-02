import { ok, fail, readBody, auth } from "@/lib/api";
import { applyTransition } from "@/lib/modeling/moderation";
import type { User } from "@/lib/types";
import { getLanguages } from "@/lib/languages";
import { invalidateEntityCache, invalidateEntityTypeCache } from "@/lib/cache";
import { getDb } from "@/lib/db";
import { attachIndexNowPublishResult } from "@/lib/discovery/http";
import type { DiscoveryEntityKind } from "@/lib/discovery/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: { entityTable: string; entityId: string } }) {
  const { user, res } = await auth("contributor");
  if (res) return res;
  try {
    const body = await readBody(req);
    const entityId = Number(ctx.params.entityId);
    const transitionId = Number(body.transition_id);
    const revisionId = body.revision_id == null || body.revision_id === "" ? undefined : Number(body.revision_id);
    if (!Number.isSafeInteger(entityId) || entityId <= 0 || !Number.isSafeInteger(transitionId) || transitionId <= 0)
      return fail("Invalid moderation target or transition.", 400);
    let kind: DiscoveryEntityKind | null = null;
    let previousStatus: string | null = null;
    if (ctx.params.entityTable === "posts") {
      const row = await getDb().one("SELECT type,status FROM posts WHERE id=$1", entityId);
      kind = row?.type === "page" ? "page" : row?.type === "post" ? "post" : null;
      previousStatus = row?.status || null;
    } else if (ctx.params.entityTable === "products") {
      const row = await getDb().one("SELECT status FROM products WHERE id=$1", entityId);
      kind = "product";
      previousStatus = row?.status || null;
    }
    const result = await applyTransition(ctx.params.entityTable, entityId, transitionId, user as User, revisionId);
    if (ctx.params.entityTable === "posts" || ctx.params.entityTable === "products") {
      for (const language of await getLanguages(false)) {
        await invalidateEntityCache(language.slug, ctx.params.entityTable, entityId);
        await invalidateEntityTypeCache(language.slug, ctx.params.entityTable);
      }
    }
    if (kind) {
      const current = await getDb().one(
        kind === "product" ? "SELECT status FROM products WHERE id=$1" : "SELECT status FROM posts WHERE id=$1",
        entityId,
      );
      return attachIndexNowPublishResult(ok(result), kind, entityId, previousStatus, current?.status || "");
    }
    return ok(result);
  }
  catch (e: any) {
    const message = String(e?.message || "Moderation transition failed.");
    const status = /not found/i.test(message) ? 404
      : /forbidden|permission/i.test(message) ? 403
      : 400;
    return fail(message, status);
  }
}