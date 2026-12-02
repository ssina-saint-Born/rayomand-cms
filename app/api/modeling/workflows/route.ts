import { ok, fail, readBody, auth } from "@/lib/api";
import { listWorkflows, createWorkflow } from "@/lib/modeling/workflows";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("editor");
  if (res) return res;
  return ok(await listWorkflows());
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const workflow = await createWorkflow(await readBody(req));
    await invalidateConfigCache();
    return ok(workflow, 201);
  }
  catch (e: any) {
    return fail(e.message);
  }
}