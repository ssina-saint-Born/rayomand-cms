import { auth } from "@/lib/api";
import { compareManifest } from "@/lib/modeling/config";
import { adminOk, configBody, configFail } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    const body = await configBody(req);
    return adminOk(await compareManifest(body.manifest ?? body));
  } catch (error) {
    return configFail(error);
  }
}
