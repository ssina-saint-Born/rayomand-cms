import { auth, fail, ok } from "@/lib/api";
import { withTransaction } from "@/lib/db";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { authorizeDiscoveryEntity, discoveryKind, validateProfilePatch } from "@/lib/discovery/service";
import { replaceKeyphrases, upsertProfile } from "@/lib/discovery/store";
import { discoveryId, discoveryObject } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = discoveryObject(await readDiscoveryBody(req));
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100)
      throw new Error("Between 1 and 100 entities are required.");
    const items = body.items.map((value) => {
      const item = discoveryObject(value);
      const kind = discoveryKind(String(item.kind));
      const id = discoveryId(item.id);
      if (!kind) throw new Error("Invalid entity kind.");
      return { kind, id, item };
    });
    for (const entry of items) {
      if (!await authorizeDiscoveryEntity(user!, entry.kind, entry.id, "edit")) return fail("Forbidden", 403);
    }
    const globalDiscovery = body.discovery && typeof body.discovery === "object" ? body.discovery : {};
    await withTransaction(async () => {
      for (const { kind, id, item } of items) {
        const profileInput = item.profile ?? globalDiscovery.profile ?? body.profile;
        const keyphrases = item.keyphrases ?? globalDiscovery.keyphrases ?? body.keyphrases;
        if (profileInput !== undefined) await upsertProfile(kind, id, validateProfilePatch(profileInput));
        if (keyphrases !== undefined) await replaceKeyphrases(kind, id, keyphrases);
      }
    });
    for (const { kind, id } of items) invalidateDiscovery("all", `${kind}:${id}`);
    return ok({ updated: items.length });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to update entities", 400);
  }
}
