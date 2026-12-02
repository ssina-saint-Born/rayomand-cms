import { fail, ok, readBody } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { accessibleForumIds } from "@/lib/assembly/access";
import { listForums } from "@/lib/assembly/forums";
import { groupCan, type AssemblyViewer } from "@/lib/assembly/permissions";
import {
  AssemblyPrefixValidationError,
  createAssemblyPrefix,
  deleteAssemblyPrefix,
  listAssemblyPrefixes,
  reorderAssemblyPrefixes,
  updateAssemblyPrefix,
  validateAssemblyPrefixForumId,
  validateAssemblyPrefixId,
  type AssemblyPrefixInput,
} from "@/lib/assembly/prefixes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function prefixFailure(error: unknown): Response {
  if (error instanceof AssemblyPrefixValidationError) return fail(error.message, 400);
  const code = (error as { code?: string })?.code;
  if (code === "42703" || code === "23502") return fail("Topic prefix storage requires a database schema update.", 503);
  throw error;
}

async function requirePrefixManager(): Promise<{ viewer: AssemblyViewer; denied: Response | null }> {
  const { viewer, user } = await assemblyViewer();
  if (!user) return { viewer, denied: fail("Unauthorized", 401) };
  const canManage = await groupCan(viewer, "manage_forums") || await groupCan(viewer, "moderate_content");
  if (!canManage) return { viewer, denied: fail("Forbidden", 403) };
  return { viewer, denied: null };
}

function parseForumId(value: string | null): number | null | undefined {
  if (value === null || value === "") return undefined;
  if (value === "global") return null;
  if (!/^[1-9]\d*$/.test(value)) throw new AssemblyPrefixValidationError("Choose a valid forum or the global scope.");
  return validateAssemblyPrefixForumId(Number(value));
}

function requestObject(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AssemblyPrefixValidationError("A valid request body is required.");
  }
  return value as Record<string, any>;
}

export async function GET(req: Request) {
  try {
    const { viewer } = await assemblyViewer();
    const url = new URL(req.url);
    const forumId = parseForumId(url.searchParams.get("forumId"));
    const manage = url.searchParams.get("manage") === "1" || url.searchParams.get("view") === "manage";
    if (manage) {
      const { denied } = await requirePrefixManager();
      if (denied) return noStore(denied);
      const [prefixes, forums] = await Promise.all([
        listAssemblyPrefixes({ forumId }),
        listForums({ includeInactive: true }),
      ]);
      return noStore(ok({
        prefixes,
        forums: forums.map((forum) => ({
          id: Number(forum.id), title: String(forum.title), slug: String(forum.slug), status: String(forum.status),
        })),
        canManage: true,
      }));
    }
    const forumIds = await accessibleForumIds(viewer);
    if (forumId !== undefined && forumId !== null && !forumIds.includes(forumId)) return noStore(fail("Forum not found", 404));
    const prefixes = await listAssemblyPrefixes({ forumId, forumIds, activeOnly: true });
    return noStore(ok({ prefixes }));
  } catch (error) {
    return prefixFailure(error);
  }
}

export async function POST(req: Request) {
  const { denied } = await requirePrefixManager();
  if (denied) return noStore(denied);
  try {
    const body = requestObject(await readBody(req));
    const action = String(body.action || "create").toLowerCase();
    if (action === "create" || action === "save" || action === "upsert") {
      const prefix = await createAssemblyPrefix({
        forumId: body.forumId,
        label: body.label ?? body.title,
        slug: body.slug,
        color: body.color,
        sortOrder: body.sortOrder ?? body.order,
        active: body.active,
        required: body.required,
      });
      return noStore(ok({ prefix }, 201));
    }
    if (action === "update") {
      const id = validateAssemblyPrefixId(body.id);
      const patch: Partial<AssemblyPrefixInput> = {};
      if (body.forumId !== undefined) patch.forumId = body.forumId;
      if (body.label !== undefined || body.title !== undefined) patch.label = body.label ?? body.title;
      if (body.slug !== undefined) patch.slug = body.slug;
      if (body.color !== undefined) patch.color = body.color;
      if (body.sortOrder !== undefined || body.order !== undefined) patch.sortOrder = body.sortOrder ?? body.order;
      if (body.active !== undefined) patch.active = body.active;
      if (body.required !== undefined) patch.required = body.required;
      const prefix = await updateAssemblyPrefix(id, patch);
      if (!prefix) return noStore(fail("Prefix not found", 404));
      return noStore(ok({ prefix }));
    }
    if (action === "delete" || action === "remove") {
      const deleted = await deleteAssemblyPrefix(validateAssemblyPrefixId(body.id));
      if (!deleted) return noStore(fail("Prefix not found", 404));
      return noStore(ok({ deleted: true }));
    }
    if (action === "reorder") {
      const prefixes = await reorderAssemblyPrefixes(body.forumId, body.ids);
      return noStore(ok({ prefixes }));
    }
    return noStore(fail("Unknown prefix action", 400));
  } catch (error) {
    return prefixFailure(error);
  }
}

export async function DELETE(req: Request) {
  const { denied } = await requirePrefixManager();
  if (denied) return noStore(denied);
  try {
    const id = validateAssemblyPrefixId(new URL(req.url).searchParams.get("id"));
    const deleted = await deleteAssemblyPrefix(id);
    if (!deleted) return noStore(fail("Prefix not found", 404));
    return noStore(ok({ deleted: true }));
  } catch (error) {
    return prefixFailure(error);
  }
}
