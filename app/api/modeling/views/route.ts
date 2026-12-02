import { ok, fail, readBody, auth } from "@/lib/api";
import { listViews, createView, getViewFieldCatalogs } from "@/lib/modeling/views";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const items = await listViews();
    if (new URL(req.url).searchParams.get("catalog") === "1") {
      const catalogs = await getViewFieldCatalogs();
      const fields = Object.fromEntries(Object.entries(catalogs).map(([base, entries]) => [base, entries.map((field) => ({
        field: field.field,
        label: field.label,
        kind: field.kind,
        value_type: field.valueType,
        multiple: field.multiple,
        content_types: field.content_types,
      }))]));
      return ok({ items, fields });
    }
    return ok({ items });
  }
  catch (e: any) {
    return fail(e.message);
  }
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const body = await readBody(req);
    const view = await createView(body);
    await invalidateConfigCache();
    return ok(view, 201);
  }
  catch (e: any) {
    return fail(e.message);
  }
}
