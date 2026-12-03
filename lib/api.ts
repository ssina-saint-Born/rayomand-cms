import { currentUser, hasRole } from "./auth";
import type { Role, User } from "./types";
import { getTranslator } from "./i18n-server";
import { headers } from "next/headers";
import { recordRequestAudit } from "./security/audit-log";
export function ok(data: any, status = 200): Response {
    return Response.json(data, { status });
}
export function fail(message: string, status = 400): Response {
    return Response.json({ error: getTranslator()(message), message_key: message, code: status }, { status });
}
export async function readBody(req: Request): Promise<any> {
    try {
        return await req.json();
    }
    catch {
        return {};
    }
}
/**
 * Route-guard used by every protected endpoint. Denials are recorded
 * (Priority 7) with the caller's address, so a brute-force run or a curious
 * insider is visible afterwards instead of vanishing into a 403.
 */
export async function auth(min: Role = "subscriber"): Promise<{
    user?: User;
    res?: Response;
}> {
    // `auth` always runs inside a route handler, so the request headers are
    // available without threading a Request through every call site.
    let request: Request | null = null;
    try {
        request = { headers: headers() } as unknown as Request;
    } catch { /* called outside a request scope (tests, scripts) */ }

    const u = (await currentUser());
    if (!u) {
        if (request) void recordRequestAudit(request, { event: "permission.denied", ok: false, detail: { reason: "unauthenticated", requires: min } });
        return { res: fail("Unauthorized", 401) };
    }
    if (!hasRole(u, min)) {
        if (request) void recordRequestAudit(request, { event: "permission.denied", ok: false, actorUserId: u.id, actorUsername: u.username, detail: { reason: "insufficient role", has: u.role, requires: min } });
        return { res: fail("Forbidden", 403) };
    }
    return { user: u };
}
export function num(v: string | null): number | undefined {
    if (v === null || v === "")
        return undefined;
    const n = parseInt(v, 10);
    return isNaN(n) ? undefined : n;
}
