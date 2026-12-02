import { auth, fail, ok, readBody } from "@/lib/api";
import { getImageSettings, saveImageSettings } from "@/lib/image-optimizer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("author");
  if (res) return res;
  return ok(await getImageSettings());
}

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  const body = await readBody(req);
  if (!body || typeof body !== "object") return fail("Invalid settings");
  return ok(await saveImageSettings(body));
}
