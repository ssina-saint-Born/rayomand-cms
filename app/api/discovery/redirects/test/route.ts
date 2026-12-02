import { auth, fail, ok } from "@/lib/api";
import { getSettings } from "@/lib/options";
import { readDiscoveryBody } from "@/lib/discovery/http";
import { resolveDiscoveryRedirect } from "@/lib/discovery/redirects/resolve";
import { getDiscoveryRoutingMap } from "@/lib/discovery/routing-map";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const body = await readDiscoveryBody(req, 20000);
    const map = await getDiscoveryRoutingMap();
    const site = await getSettings();
    if (!site.site_url) return fail("Configure the public site URL before testing redirects", 400);
    const decision = resolveDiscoveryRedirect(String(body.path || "/"), String(body.query || ""), String(body.lang || ""), map, site.site_url);
    return ok({ decision, matched: Boolean(decision) });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to test redirect", 400);
  }
}
