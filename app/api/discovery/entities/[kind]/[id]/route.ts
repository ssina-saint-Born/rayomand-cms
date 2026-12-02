import { auth, fail, ok } from "@/lib/api";
import { withTransaction } from "@/lib/db";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { authorizeDiscoveryEntity, discoveryKind, validateProfilePatch } from "@/lib/discovery/service";
import { getProfile, listKeyphrases, replaceKeyphrases, upsertProfile } from "@/lib/discovery/store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: { kind: string; id: string } };

export async function GET(_req: Request, { params }: Context) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const kind = discoveryKind(params.kind);
  const id = Number(params.id);
  if (!kind || !Number.isInteger(id) || id <= 0) return fail("Invalid entity", 400);
  if (!await authorizeDiscoveryEntity(user!, kind, id, "view")) return fail("Forbidden", 403);
  const [profile, keyphrases] = await Promise.all([getProfile(kind, id), listKeyphrases(kind, id)]);
  return ok({ profile, keyphrases });
}

export async function POST(req: Request, { params }: Context) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  const kind = discoveryKind(params.kind);
  const id = Number(params.id);
  if (!kind || !Number.isInteger(id) || id <= 0) return fail("Invalid entity", 400);
  if (!await authorizeDiscoveryEntity(user!, kind, id, "edit")) return fail("Forbidden", 403);
  try {
    const body = await readDiscoveryBody(req);
    const profile = validateProfilePatch(body.profile ?? body);
    const result = await withTransaction(async () => {
      const savedProfile = await upsertProfile(kind, id, profile);
      const keyphrases = body.keyphrases === undefined
        ? await listKeyphrases(kind, id)
        : await replaceKeyphrases(kind, id, body.keyphrases);
      return { profile: savedProfile, keyphrases };
    });
    invalidateDiscovery("all", `${kind}:${id}`);
    return ok(result);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save discovery profile", 400);
  }
}
