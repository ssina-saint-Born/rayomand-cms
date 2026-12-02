import { auth } from "@/lib/api";
import { compareSnapshot } from "@/lib/modeling/config";
import { adminOk, configFail, snapshotId } from "../../../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    return adminOk(await compareSnapshot(snapshotId(ctx.params.id)));
  } catch (error) {
    return configFail(error);
  }
}
