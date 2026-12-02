import { auth } from "@/lib/api";
import { exportSnapshot, listSnapshots } from "@/lib/modeling/config";
import { adminOk, configBody, configFail } from "../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    return adminOk({ items: await listSnapshots() });
  } catch (error) {
    return configFail(error);
  }
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    const body = await configBody(req);
    const label = body.label === undefined || body.label === null || body.label === "" ? "snapshot" : body.label;
    if (typeof label !== "string") throw new Error("Invalid snapshot label.");
    return adminOk(await exportSnapshot(label), 201);
  } catch (error) {
    return configFail(error);
  }
}
