import { auth, fail, ok } from "@/lib/api";
import { withTransaction } from "@/lib/db";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { authorizeDiscoveryEntity, discoveryKind } from "@/lib/discovery/service";
import { listSchemaBindings, listSchemaTemplates, replaceSchemaBindings } from "@/lib/discovery/store";
import { discoveryId, validateSchemaBindings } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: { kind: string; id: string } };

export async function GET(_req: Request, { params }: Context) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const kind = discoveryKind(params.kind);
  const id = discoveryId(params.id);
  if (!kind || !await authorizeDiscoveryEntity(user!, kind, id, "view")) return fail("Forbidden", 403);
  const [bindings, templates] = await Promise.all([listSchemaBindings(kind, id), listSchemaTemplates()]);
  return ok({ bindings, templates });
}

export async function POST(req: Request, { params }: Context) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  const kind = discoveryKind(params.kind);
  const id = discoveryId(params.id);
  if (!kind || !await authorizeDiscoveryEntity(user!, kind, id, "edit")) return fail("Forbidden", 403);
  try {
    const body = await readDiscoveryBody(req);
    const bindings = validateSchemaBindings(body.bindings ?? body);
    const saved = await withTransaction(() => replaceSchemaBindings(kind, id, bindings));
    invalidateDiscovery("all", `${kind}:${id}`);
    return ok({ bindings: saved });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save schema bindings", 400);
  }
}
