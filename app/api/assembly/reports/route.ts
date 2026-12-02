import { fail, ok, readBody } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { listReports, reportItem, resolveReport, type AssemblyReportItemType } from "@/lib/assembly/abuse";
import { accessibleForumIds, canAccessPost, canAccessTopic, moderatableForumIds } from "@/lib/assembly/access";
import { groupCan, type AssemblyViewer } from "@/lib/assembly/permissions";
import { getPost } from "@/lib/assembly/posts";
import { getTopic } from "@/lib/assembly/topics";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  if (!(await groupCan(viewer, "moderate_content"))) return fail("Forbidden", 403);
  const url = new URL(req.url);
  const itemType = url.searchParams.get("itemType") || undefined;
  const rawItemId = url.searchParams.get("itemId");
  const itemId = rawItemId ? Number(rawItemId) : undefined;
  if (itemId !== undefined && (!Number.isInteger(itemId) || itemId <= 0)) return fail("Invalid report item", 400);
  try {
    return ok(await listReports({
      status: (url.searchParams.get("status") || "open") as "open" | "resolved" | "all",
      itemType: itemType as AssemblyReportItemType | undefined,
      itemId,
      forumIds: await moderatableForumIds(viewer),
      limit: Number(url.searchParams.get("limit")) || undefined,
      offset: Number(url.searchParams.get("offset")) || undefined,
    }));
  } catch (error) {
    return routeFailure(error);
  }
}

export async function POST(req: Request) {
  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  const body = await readBody(req);
  const action = String(body.action || "report");

  if (action === "resolve") {
    if (!(await groupCan(viewer, "moderate_content"))) return fail("Forbidden", 403);
    const reportId = Number(body.id || body.reportId);
    if (!Number.isInteger(reportId) || reportId <= 0) return fail("A report is required.", 400);
    try {
      await ensureReportAccess(viewer, reportId);
      return ok(await resolveReport(reportId, user.id, {
        unapprove: body.unapprove === true || body.resolution === "unapprove",
        note: String(body.note || ""),
      }));
    } catch (error) {
      return routeFailure(error);
    }
  }

  if (action !== "report") return fail("Unknown action", 400);
  const itemType = String(body.itemType || "") as AssemblyReportItemType;
  const itemId = Number(body.itemId);
  if (itemType !== "topic" && itemType !== "post") return fail("Invalid report item type.", 400);
  if (!Number.isInteger(itemId) || itemId <= 0) return fail("Invalid report item", 400);
  const item = itemType === "topic" ? await getTopic(itemId) : await getPost(itemId);
  if (!item) return fail(itemType === "topic" ? "Topic not found." : "Reply not found.", 404);
  if (!(await (itemType === "topic" ? canAccessTopic(viewer, item) : canAccessPost(viewer, item)))) return fail("Forbidden", 403);
  try {
    return ok(await reportItem({ itemType, itemId, userId: user.id, reason: body.reason, details: body.details }), 201);
  } catch (error) {
    return routeFailure(error);
  }
}

async function ensureReportAccess(viewer: AssemblyViewer, reportId: number): Promise<void> {
  const report = await getDb().one("SELECT item_type,item_id FROM ry_assembly_reports WHERE id=$1", reportId);
  if (!report) throw new Error("Report not found.");
  const topic = report.item_type === "topic" ? await getTopic(Number(report.item_id)) : null;
  const post = report.item_type === "post" ? await getPost(Number(report.item_id)) : null;
  const item = topic || post;
  if (!item) throw new Error("Reported item not found.");
  const forumIds = await moderatableForumIds(viewer);
  if (!forumIds.includes(Number(item.forum_id))) throw new Error("Forbidden");
  if (!(await (topic ? canAccessTopic(viewer, topic) : canAccessPost(viewer, post)))) throw new Error("Forbidden");
}

function routeFailure(error: unknown): Response {
  const message = error instanceof Error ? error.message : "";
  if (/not found/i.test(message)) return fail(message, 404);
  if (/forbidden/i.test(message)) return fail("Forbidden", 403);
  if (message) return fail(message, 400);
  return fail("Unable to complete this action.", 500);
}
