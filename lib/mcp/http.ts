import { fail } from "../api";
import { currentUser, hasRole } from "../auth";
import type { Role, User } from "../types";

/** Same CSRF/same-origin contract the browser Studio mutations already use. */
export function validateMcpMutation(req: Request): Response | null {
    if (req.headers.get("sec-fetch-site") === "cross-site") return fail("Forbidden", 403);
    const origin = req.headers.get("origin");
    if (origin) {
        try {
            const originUrl = new URL(origin);
            const requestUrl = new URL(req.url);
            if (originUrl.host !== requestUrl.host) return fail("Forbidden", 403);
        } catch {
            return fail("Forbidden", 403);
        }
    }
    return null;
}

/**
 * Admin surface that must be reachable only from the signed-in Studio session.
 * An MCP bearer token is deliberately rejected, so automation tokens can never
 * be used to mint, inspect or revoke other tokens.
 */
export async function requireAdminSession(req: Request, min: Role = "administrator"): Promise<{ user?: User; res?: Response }> {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") || "");
    if (bearer) return { res: fail("This admin endpoint requires a Studio session.", 403) };
    const user = await currentUser();
    if (!user) return { res: fail("Unauthorized", 401) };
    if (!hasRole(user, min)) return { res: fail("Forbidden", 403) };
    return { user };
}

export function bearerToken(req: Request): string {
    const header = req.headers.get("authorization") || "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    return match ? match[1].trim() : "";
}