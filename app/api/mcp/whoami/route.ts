import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { resolveMcpIdentity } from "@/lib/mcp/tokens";
import { bearerToken } from "@/lib/mcp/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** First call the MCP server makes: proves the token works and reports its scopes. */
export async function GET(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Invalid or expired MCP token.", 401);
    const identity = await resolveMcpIdentity(bearerToken(req));
    if (!identity) return fail("This endpoint requires an MCP token (kind=mcp).", 403);
    if (Number(identity.userId) !== Number(user.id)) return fail("Token and user mismatch.", 403);
    return ok({
        cms: "Rayomand CMS",
        token: { id: identity.tokenId, name: identity.name, scopes: identity.scopes },
        user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role },
    });
}