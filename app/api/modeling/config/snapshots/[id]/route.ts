import { auth } from "@/lib/api";
import { ConfigValidationError, deleteSnapshot, getSnapshot } from "@/lib/modeling/config";
import { adminOk, configFail, snapshotId } from "../../shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    const snapshot = await getSnapshot(snapshotId(ctx.params.id));
    if (!snapshot) return configFail(new ConfigValidationError("Snapshot not found."));
    if (new URL(req.url).searchParams.get("download") === "1") {
      return new Response(JSON.stringify(snapshot.data, null, 2), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="configuration-${snapshot.id}.json"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    return adminOk(snapshot);
  } catch (error) {
    return configFail(error);
  }
}

export async function DELETE(_req: Request, ctx: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  try {
    await deleteSnapshot(snapshotId(ctx.params.id));
    return adminOk({ deleted: true });
  } catch (error) {
    return configFail(error);
  }
}
