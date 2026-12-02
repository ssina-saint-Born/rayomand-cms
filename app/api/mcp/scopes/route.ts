import { ok } from "@/lib/api";
import { MCP_DEFAULT_SCOPES, MCP_SCOPE_CATALOG } from "@/lib/mcp/scopes";
import { requireAdminSession } from "@/lib/mcp/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await requireAdminSession(req);
    if (res) return res;
    return ok({ scopes: MCP_SCOPE_CATALOG, defaults: MCP_DEFAULT_SCOPES });
}