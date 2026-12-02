import { ok, fail, readBody, auth } from "@/lib/api";
import { listLayouts, createLayout } from "@/lib/modeling/layouts";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("author");
  if (res) return res;
  return ok(await listLayouts());
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const layout = await createLayout(await readBody(req));
    await invalidateConfigCache([], ["/", "/studio/layouts"]);
    return ok(layout, 201);
  } catch (error: any) {
    return fail(error?.message || "Invalid layout.");
  }
}
