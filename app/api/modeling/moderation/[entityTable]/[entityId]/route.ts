import { ok, fail, auth } from "@/lib/api";
import { moderationView } from "@/lib/modeling/moderation";
import type { User } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: { entityTable: string; entityId: string } }) {
  const { user, res } = await auth("contributor");
  if (res) return res;
  const entityId = Number(ctx.params.entityId);
  if (!Number.isSafeInteger(entityId) || entityId <= 0) return fail("Invalid moderation target.", 400);
  const contentTypeId = null; // moderationView resolves the bundle when null
  const view = await moderationView(ctx.params.entityTable, entityId, contentTypeId, user as User);
  if (!view) return fail("This entity is not moderated.", 404);
  return ok(view);
}