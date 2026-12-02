import { ok, fail, readBody, auth } from "@/lib/api";
import { getEntityFieldValues, setEntityFieldValues, flattenFieldValues } from "@/lib/modeling/fieldValues";
import { getContentType } from "@/lib/modeling/contentTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_TABLES = new Set(["posts", "products", "media"]);

function failureStatus(message: string): number {
  if (message === "Forbidden") return 403;
  if (message === "Not found") return 404;
  return 400;
}

export async function GET(req: Request) {
  const { user, res } = await auth("contributor");
  if (res) return res;
  const url = new URL(req.url);
  const table = url.searchParams.get("table") || "";
  const entityId = Number(url.searchParams.get("id"));
  const contentTypeId = Number(url.searchParams.get("content_type_id"));
  if (!ALLOWED_TABLES.has(table) || !Number.isInteger(entityId) || entityId <= 0 || !Number.isInteger(contentTypeId) || contentTypeId <= 0) return fail("Invalid entity reference.");
  const ct = await getContentType(contentTypeId);
  if (!ct) return fail("Content type not found.", 404);
  try {
    return ok(flattenFieldValues(await getEntityFieldValues(table, entityId, contentTypeId, user!)));
  } catch (error: any) {
    const message = error?.message || "Invalid entity reference.";
    return fail(message, failureStatus(message));
  }
}

export async function PUT(req: Request) {
  const { user, res } = await auth("contributor");
  if (res) return res;
  const url = new URL(req.url);
  const table = url.searchParams.get("table") || "";
  const entityId = Number(url.searchParams.get("id"));
  const contentTypeId = Number(url.searchParams.get("content_type_id"));
  if (!ALLOWED_TABLES.has(table) || !Number.isInteger(entityId) || entityId <= 0 || !Number.isInteger(contentTypeId) || contentTypeId <= 0) return fail("Invalid entity reference.");
  const ct = await getContentType(contentTypeId);
  if (!ct) return fail("Content type not found.", 404);
  try {
    const values = await setEntityFieldValues(table, entityId, contentTypeId, await readBody(req), user!);
    return ok(flattenFieldValues(values));
  }
  catch (e: any) {
    const message = e?.message || "Invalid field values.";
    return fail(message, failureStatus(message));
  }
}