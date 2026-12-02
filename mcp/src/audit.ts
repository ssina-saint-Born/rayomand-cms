import type { CmsClient } from "./client.js";

export interface AuditReport {
    tool: string;
    scope: string;
    method: string;
    path: string;
    ok: boolean;
    statusCode?: number;
    durationMs?: number;
    error?: string;
    args?: unknown;
}

/**
 * Reports a finished tool call so the Studio audit log stays complete.
 * Auditing never breaks the caller: failures are swallowed.
 */
export async function reportCall(client: CmsClient, report: AuditReport): Promise<void> {
    try {
        await client.call("POST", "/api/mcp/audit", { body: report });
    } catch {
        /* ignore */
    }
}