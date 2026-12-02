import { auth, ok } from "@/lib/api";
import { listImageAssets } from "@/lib/image-optimizer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { user, res } = await auth("author");
  if (res) return res;
  const search = new URL(req.url).searchParams.get("q") || "";
  return ok(await listImageAssets(user!, search));
}
