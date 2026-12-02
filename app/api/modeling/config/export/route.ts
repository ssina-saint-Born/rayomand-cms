import { auth } from "@/lib/api";
import { loadActiveConfig, redactManifest, summarizeManifest } from "@/lib/modeling/config";
import { adminOk, configFail } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    const data = redactManifest(await loadActiveConfig());
    const response = adminOk({ manifest: data, summary: summarizeManifest(data) });
    response.headers.set("Content-Disposition", `attachment; filename="config-${new Date().toISOString().slice(0, 10)}.json"`);
    return response;
  } catch (error) {
    return configFail(error);
  }
}
