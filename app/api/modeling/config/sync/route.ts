import { auth } from "@/lib/api";
import { importManifest } from "@/lib/modeling/config";
import { adminOk, configBody, configFail, importOptions } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    const body = await configBody(req);
    const options = importOptions(body, "sync");
    return adminOk(await importManifest(body.manifest ?? body, options));
  } catch (error) {
    return configFail(error);
  }
}
