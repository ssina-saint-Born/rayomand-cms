import { ok, fail } from "@/lib/api";
import { listSecurityEvents } from "@/lib/security/audit-log";
import { currentUser } from "@/lib/auth";
import { hasRole } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Reads the security audit trail (Priority 7). Only an editor or above may
 * read it, and it never carries credential material by construction — the
 * writer redacts before the row is written.
 */
export async function GET(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    if (!hasRole(user, "editor")) return fail("Forbidden", 403);
    const url = new URL(req.url);
    return ok(await listSecurityEvents(
        Number(url.searchParams.get("limit")) || 200,
        Number(url.searchParams.get("offset")) || 0,
    ));
}