import { getDb, now } from "../db";

export interface McpAuditEntry {
    tokenId: number;
    userId: number;
    tool: string;
    scope?: string;
    method?: string;
    path?: string;
    ok: boolean;
    statusCode?: number;
    durationMs?: number;
    error?: string;
    args?: unknown;
}

const SENSITIVE = /(token|password|secret|api[_-]?key|authorization|cookie|session)/i;
const MAX_ARGS_CHARS = 4000;

/** Keep credentials out of the audit trail and keep rows bounded. */
export function redactAuditArgs(value: unknown): string {
    let text = "";
    try {
        text = JSON.stringify(value ?? null) ?? "null";
    } catch {
        text = JSON.stringify({ note: "unserializable arguments" });
    }
    if (text.length > MAX_ARGS_CHARS) text = `${text.slice(0, MAX_ARGS_CHARS)}…[truncated]`;
    return text.replace(/("(?:[a-z0-9_.-]*)?"\s*:\s*")([^"]*)(")/gi, (_whole, head: string, body: string, tail: string) => {
        const key = head.match(/"([a-z0-9_.-]*)"\s*:/i)?.[1] ?? "";
        return SENSITIVE.test(key) ? `${head}[redacted]${tail}` : `${head}${body}${tail}`;
    });
}

export async function recordMcpCall(entry: McpAuditEntry): Promise<void> {
    try {
        await getDb().execute(
            `INSERT INTO mcp_tool_calls
              (token_id,user_id,tool,scope,method,path,ok,status_code,duration_ms,error,args,created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            Math.trunc(Number(entry.tokenId) || 0), Math.trunc(Number(entry.userId) || 0),
            String(entry.tool || "").slice(0, 120), String(entry.scope || "").slice(0, 60),
            String(entry.method || "").slice(0, 10), String(entry.path || "").slice(0, 500),
            entry.ok ? 1 : 0,
            Number.isFinite(entry.statusCode as number) ? Number(entry.statusCode) : null,
            Number.isFinite(entry.durationMs as number) ? Math.trunc(Number(entry.durationMs)) : null,
            String(entry.error || "").slice(0, 500), redactAuditArgs(entry.args), now(),
        );
    } catch {
        // Auditing must never break an agent's tool call.
    }
}

export async function listMcpCalls(options: { limit?: number; offset?: number } = {}): Promise<{ items: any[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(Number(options.limit) || 50)));
    const offset = Math.max(0, Math.trunc(Number(options.offset) || 0));
    const total = Number((await getDb().one("SELECT COUNT(*)::int AS count FROM mcp_tool_calls")).count || 0);
    const items = await getDb().many(
        `SELECT c.id,c.tool,c.scope,c.method,c.path,c.ok,c.status_code,c.duration_ms,c.error,c.args,c.created_at,
                c.user_id,u.username,u.display_name,t.name AS token_name
         FROM mcp_tool_calls c
         LEFT JOIN users u ON u.id=c.user_id
         LEFT JOIN api_tokens t ON t.id=c.token_id
         ORDER BY c.id DESC LIMIT $1 OFFSET $2`,
        limit, offset,
    );
    return { items: items.map((row) => ({ ...row, ok: Boolean(Number(row.ok)), args: safeArgs(row.args) })), total };
}

function safeArgs(value: unknown): unknown {
    try { return JSON.parse(String(value)); } catch { return null; }
}