import { getDiscoverySettings } from "@/lib/discovery/settings";
import { getDiscoveryRoutingMap } from "@/lib/discovery/routing-map";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await getDiscoverySettings();
  if (!settings.enabled) return Response.json({ version: Date.now(), enabled: false, origin: "", default_language: "", languages: [], rules: [] });
  return Response.json(await getDiscoveryRoutingMap(), { headers: { "cache-control": "public, max-age=30, stale-while-revalidate=60" } });
}
