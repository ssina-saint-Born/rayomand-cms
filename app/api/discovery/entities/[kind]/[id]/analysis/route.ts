import { createHash } from "node:crypto";
import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { analyzeDiscoveryEntity } from "@/lib/discovery/entities";
import { authorizeDiscoveryEntity, discoveryKind } from "@/lib/discovery/service";
import { saveAnalysis } from "@/lib/discovery/store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: { kind: string; id: string } }) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const kind = discoveryKind(params.kind);
  const id = Number(params.id);
  if (!kind || !Number.isInteger(id) || id <= 0) return fail("Invalid entity", 400);
  if (!await authorizeDiscoveryEntity(user!, kind, id, "edit")) return fail("Forbidden", 403);
  const { entity, result } = await analyzeDiscoveryEntity(kind, id);
  const hash = createHash("sha256").update(`${entity.updated_at}\n${entity.content}\n${entity.title}`).digest("hex");
  await saveAnalysis(kind, id, hash, result);
  invalidateDiscovery("analysis", `${kind}:${id}`);
  return ok(result);
}
