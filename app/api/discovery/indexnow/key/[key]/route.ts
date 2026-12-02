import { fail } from "@/lib/api";
import { getDiscoverySettings } from "@/lib/discovery/settings";
import { validateIndexNowKey } from "@/lib/discovery/indexnow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { key: string } }) {
  if (!validateIndexNowKey(params.key)) return fail("Not found", 404);
  const settings = await getDiscoverySettings();
  if (!settings.indexnow_enabled || settings.indexnow_key !== params.key) return fail("Not found", 404);
  return new Response(`${settings.indexnow_key}\n`, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
