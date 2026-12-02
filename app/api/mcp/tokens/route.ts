import { ok, fail, readBody } from "@/lib/api";
import { createMcpToken, listMcpTokens } from "@/lib/mcp/tokens";
import { MCP_DEFAULT_SCOPES } from "@/lib/mcp/scopes";
import { requireAdminSession, validateMcpMutation } from "@/lib/mcp/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await requireAdminSession(req);
    if (res) return res;
    return ok({ items: await listMcpTokens(), defaults: MCP_DEFAULT_SCOPES });
}

export async function POST(req: Request) {
    const { user, res } = await requireAdminSession(req);
    if (res) return res;
    const invalid = validateMcpMutation(req);
    if (invalid) return invalid;
    const body = await readBody(req);
    const scopes = Array.isArray(body?.scopes)
        ? body.scopes.map((scope: unknown) => String(scope))
        : body?.scopes === undefined
          ? MCP_DEFAULT_SCOPES
          : String(body.scopes).split(/[\s,]+/);
    try {
        const created = await createMcpToken({
            userId: user!.id,
            name: body?.name,
            scopes,
            ttlDays: body?.ttlDays ? Number(body.ttlDays) : undefined,
        });
        return ok(created, 201);
    } catch (error) {
        return fail(error instanceof Error ? error.message : "Unable to create token", 400);
    }
}