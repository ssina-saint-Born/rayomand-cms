import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody, validateMutationRequest } from "@/lib/discovery/http";
import { validateDiscoveryWatcherUrl } from "@/lib/discovery/redirects/watchers";
import { listWatchers, saveWatcher } from "@/lib/discovery/store";
import type { DiscoveryWatcher } from "@/lib/discovery/types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("administrator");
  if (res) return res;
  return ok(await listWatchers());
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  try {
    const body = await readDiscoveryBody(req, 20000) as DiscoveryWatcher;
    await validateDiscoveryWatcherUrl(String(body.url || ""));
    if (!String(body.name || "").trim() || body.name.length > 120) return fail("A watcher name is required", 400);
    if (body.method !== "GET" && body.method !== "HEAD") return fail("Invalid watcher method", 400);
    const expected = Number(body.expected_status);
    if (!Number.isInteger(expected) || expected < 100 || expected > 599) return fail("Invalid expected status", 400);
    const interval = Math.max(30, Math.min(86400, Number(body.interval_seconds) || 300));
    return ok(await saveWatcher({
      ...body, name: body.name.trim(), expected_status: expected, interval_seconds: interval,
      next_check_at: new Date().toISOString(),
    }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to save watcher", 400);
  }
}
