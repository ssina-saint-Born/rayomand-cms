import { auth, fail, ok } from "@/lib/api";
import { invalidateDiscovery } from "@/lib/discovery/cache";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { listSchemaTemplates, saveSchemaTemplate } from "@/lib/discovery/store";
import { validateSchemaTemplate } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  return ok(await listSchemaTemplates());
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req);
    const saved = await saveSchemaTemplate(validateSchemaTemplate(body));
    invalidateDiscovery("all");
    return ok(saved, 201);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save schema template", 400);
  }
}
