import { auth, ok } from "@/lib/api";
import { scanLibrary } from "@/lib/image-optimizer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const { res } = await auth("editor");
  if (res) return res;
  return ok(await scanLibrary());
}
