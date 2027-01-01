import { fail, ok } from "@/lib/api";
import { verifyDiscoveryInternalBody } from "@/lib/discovery/internal";
import { recordDiscoveryHit } from "@/lib/discovery/redirects/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (req.headers.get("x-rm-internal") !== "1") return fail("Forbidden", 403);
  try {
    const length = Number(req.headers.get("content-length") || 0);
    if (length > 20000) return fail("Forbidden", 403);
    const raw = await req.text();
    if (Buffer.byteLength(raw) > 20000 || !await verifyDiscoveryInternalBody(raw, req.headers.get("x-rm-discovery-proof") || "")) return fail("Forbidden", 403);
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Forbidden", 403);
    await recordDiscoveryHit(Number(body.rule_id), String(body.path || "/").slice(0, 4096), String(body.referrer || "").slice(0, 2048));
    return ok({ recorded: true });
  } catch (error) {
    console.error("[discovery] redirect hit could not be recorded:", error instanceof Error ? error.message : String(error));
    return fail("Unable to record the redirect hit.", 500);
  }
}
