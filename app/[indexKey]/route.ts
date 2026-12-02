import { getDiscoverySettings } from "@/lib/discovery/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: { indexKey: string } }) {
  const settings = await getDiscoverySettings();
  if (!settings.indexnow_enabled || !settings.indexnow_key || params.indexKey !== settings.indexnow_key) return new Response("Not found", { status: 404 });
  return new Response(settings.indexnow_key, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
