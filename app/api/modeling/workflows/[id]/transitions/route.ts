import { ok, fail, readBody, auth } from "@/lib/api";
import { addTransition } from "@/lib/modeling/workflows";
import { invalidateConfigCache } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const transition = await addTransition(Number(params.id), await readBody(req));
    await invalidateConfigCache();
    return ok(transition, 201);
  }
  catch (e: any) {
    return fail(e.message);
  }
}