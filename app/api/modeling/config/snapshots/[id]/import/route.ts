import { auth } from "@/lib/api";
import { importSnapshot } from "@/lib/modeling/config";
import { adminOk, configBody, configFail, importOptions, snapshotId } from "../../../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    const body = await configBody(req);
    const options = importOptions(body);
    return adminOk(await importSnapshot(snapshotId(ctx.params.id), options));
  } catch (error) {
    return configFail(error);
  }
}
