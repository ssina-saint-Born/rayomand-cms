import { ok, fail, readBody } from "@/lib/api";
import { revokeMcpToken } from "@/lib/mcp/tokens";
import { requireAdminSession, validateMcpMutation } from "@/lib/mcp/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
    const { res } = await requireAdminSession(req);
    if (res) return res;
    const invalid = validateMcpMutation(req);
    if (invalid) return invalid;
    await readBody(req).catch(() => ({}));
    const id = Math.trunc(Number(params.id));
    if (!Number.isSafeInteger(id) || id <= 0) return fail("Token not found", 404);
    const revoked = await revokeMcpToken(id);
    if (!revoked) return fail("Token not found or already revoked", 404);
    return ok({ revoked: true, id });
}