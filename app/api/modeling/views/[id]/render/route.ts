import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { cachedRead, viewCacheContext, withCachePolicy } from "@/lib/cache";
import { getContentLanguage } from "@/lib/i18n-server";
import { getView, executeView, viewAccessDecision, MAX_PAGE } from "@/lib/modeling/views";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: { id: string } }) {
  const id = Number(ctx.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail("Invalid view id.");
  try {
    const view = await getView(id);
    if (!view) return fail("View not found.", 404);
    const user = await currentUser();
    const denied = viewAccessDecision(view, user);
    if (denied) return fail(denied.message, denied.status);

    const url = new URL(req.url);
    const rawPage = url.searchParams.get("page");
    const page = rawPage === null || rawPage === "" ? 1 : Number(rawPage);
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return fail(`Page must be between 1 and ${MAX_PAGE}.`);

    const exposed: Record<string, unknown> = Object.create(null);
    for (const key of new Set(url.searchParams.keys())) {
      if (key === "page" || key === "per_page") continue;
      const values = url.searchParams.getAll(key);
      exposed[key] = values.length > 1 ? values : values[0];
    }

    // Only an anonymous public read is shareable: the result of an
    // authenticated view depends on the viewer, and the entity-type tag makes
    // content edits invalidate the stored page.
    const shared = !user && view.access === "public";
    const locale = await getContentLanguage();
    const context = {
      ...viewCacheContext(locale, view.id),
      entityType: view.base,
      visibility: shared ? "public" as const : "private" as const,
    };
    const cacheKey = ["view", locale, view.id, page, JSON.stringify(Object.keys(exposed).sort().map((key) => [key, exposed[key]]))];
    // executeView rechecks access and applies query values only to filters
    // explicitly marked exposed; publication predicates cannot be overridden.
    const data = shared
      ? await cachedRead(cacheKey, context, () => executeView(view, { page, exposed, user }))
      : await executeView(view, { page, exposed, user });
    return withCachePolicy(ok(data), context);
  }
  catch (e: any) {
    return fail(e.message, [401, 403, 404].includes(e.status) ? e.status : 400);
  }
}
