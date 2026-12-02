import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { validateMutationRequest } from "@/lib/discovery/http";
import { deleteSchemaTemplate } from "@/lib/discovery/store";
import { discoveryId } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    await deleteSchemaTemplate(discoveryId(params.id));
    invalidateDiscovery("all");
    return ok({ deleted: true });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to delete schema template", 400);
  }
}
