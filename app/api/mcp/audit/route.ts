import { ok, fail, readBody } from "@/lib/api";
import { listMcpCalls, recordMcpCall } from "@/lib/mcp/audit";
import { resolveMcpIdentity } from "@/lib/mcp/tokens";
import { bearerToken, requireAdminSession } from "@/lib/mcp/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await requireAdminSession(req);
    if (res) return res;
    const url = new URL(req.url);
    return ok(await listMcpCalls({
        limit: Number(url.searchParams.get("limit")) || undefined,
        offset: Number(url.searchParams.get("offset")) || undefined,
    }));
}

/** Called by the MCP server after every tool call, so the audit trail stays complete. */
export async function POST(req: Request) {
    const identity = await resolveMcpIdentity(bearerToken(req));
    if (!identity) return fail("An MCP token is required to record automation activity.", 401);
    const body = await readBody(req);
    const tool = String(body?.tool || "").slice(0, 120);
    if (!tool) return fail("A tool name is required.", 400);
    await recordMcpCall({
        tokenId: identity.tokenId, userId: identity.userId, tool,
        scope: String(body?.scope || ""), method: String(body?.method || "").toUpperCase(),
        path: String(body?.path || ""), ok: body?.ok !== false,
        statusCode: Number(body?.statusCode) || undefined, durationMs: Number(body?.durationMs) || undefined,
        error: String(body?.error || ""), args: body?.args,
    });
    return ok({ recorded: true });
}