import { getDb, now } from "../db";
import { issueApiToken, resolveApiTokenRecord, revokeApiToken } from "../api-tokens";
import { MCP_DEFAULT_SCOPES, isValidScope, normalizeScopes, scopeAllows } from "./scopes";
import type { Role, User } from "../types";
import { recordSecurityEvent } from "../security/audit-log";

export const MCP_TOKEN_KIND = "mcp";
export const MCP_DEFAULT_TTL_DAYS = 90;

export interface McpTokenSummary {
    id: number;
    user_id: number;
    name: string;
    scopes: string[];
    expires_at: string | null;
    revoked_at: string | null;
    last_used_at: string | null;
    created_at: string;
    username: string;
    display_name: string;
    role: Role;
    revoked: boolean;
    expired: boolean;
}

export async function createMcpToken(input: {
    userId: number;
    name?: string;
    scopes?: string[];
    ttlDays?: number;
}): Promise<{ token: string } & McpTokenSummary> {
    const requested = input.scopes === undefined ? MCP_DEFAULT_SCOPES : input.scopes;
    const scopes = normalizeScopes(requested);
    if (!scopes.length) throw new Error("At least one scope is required.");
    const unsupported = scopes.find((scope) => !isValidScope(scope));
    if (unsupported) throw new Error(`Unsupported scope: ${unsupported}`);
    const ttlDays = Math.max(1, Math.min(730, Math.trunc(Number(input.ttlDays) || MCP_DEFAULT_TTL_DAYS)));
    const issued = await issueApiToken({
        userId: input.userId,
        name: String(input.name || "MCP agent").slice(0, 120),
        kind: MCP_TOKEN_KIND,
        scopes,
        ttlDays,
    });
    const row = await getDb().one(
        `SELECT t.id,t.user_id,t.name,t.scopes,t.expires_at,t.revoked_at,t.last_used_at,t.created_at,
                u.username,u.display_name,u.role
         FROM api_tokens t LEFT JOIN users u ON u.id=t.user_id WHERE t.id=$1`,
        issued.id,
    );
    // Priority 7 — an agent credential that can act as a human is worth knowing
    // about. The token itself is never written to the log.
    void recordSecurityEvent({
        event: "token.issued",
        actorUserId: input.userId,
        targetType: "mcp_token",
        targetId: issued.id,
        detail: { name: String(input.name || "MCP agent").slice(0, 120), scopes },
    });
    return { token: issued.token, ...summarize(row) };
}

export async function listMcpTokens(): Promise<McpTokenSummary[]> {
    const rows = await getDb().many(
        `SELECT t.id,t.user_id,t.name,t.scopes,t.expires_at,t.revoked_at,t.last_used_at,t.created_at,
                u.username,u.display_name,u.role
         FROM api_tokens t LEFT JOIN users u ON u.id=t.user_id
         WHERE t.kind='mcp' ORDER BY t.id DESC`,
    );
    return rows.map(summarize);
}

export async function revokeMcpToken(id: number): Promise<boolean> {
    const revoked = await revokeApiToken(id);
    if (revoked) {
        // Priority 7 — revoking an agent credential is recorded so a later
        // investigation can tell when the door was closed.
        void recordSecurityEvent({
            event: "token.revoked",
            targetType: "mcp_token",
            targetId: id,
        });
    }
    return revoked;
}

export interface McpIdentity {
    tokenId: number;
    userId: number;
    scopes: string[];
    name: string;
}

/** Resolve an `rma_` bearer token that was issued for MCP automation. */
export async function resolveMcpIdentity(raw: string): Promise<McpIdentity | null> {
    const row = await resolveApiTokenRecord(raw);
    if (!row || String(row.kind || "") !== MCP_TOKEN_KIND) return null;
    return {
        tokenId: Number(row.id), userId: Number(row.user_id),
        scopes: normalizeScopes(row.scopes), name: String(row.name || ""),
    };
}

/** Fail fast when a token may not run a tool that requires the given scope. */
export function identityAllows(identity: McpIdentity, scope: string): boolean {
    return scopeAllows(identity.scopes, scope);
}

export async function tokenUser(tokenId: number): Promise<User | null> {
    const row = await getDb().one(
        `SELECT u.id,u.username,u.email,u.display_name,u.role,u.bio,u.created_at
         FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.id=$1`,
        tokenId,
    );
    return (row as User) || null;
}

function summarize(row: any): McpTokenSummary {
    return {
        id: Number(row.id), user_id: Number(row.user_id), name: String(row.name || ""),
        scopes: normalizeScopes(row.scopes), expires_at: row.expires_at ? String(row.expires_at) : null,
        revoked_at: row.revoked_at ? String(row.revoked_at) : null,
        last_used_at: row.last_used_at ? String(row.last_used_at) : null,
        created_at: String(row.created_at || ""),
        username: String(row.username || ""), display_name: String(row.display_name || ""),
        role: String(row.role || "subscriber") as Role,
        revoked: Boolean(row.revoked_at),
        expired: row.expires_at ? new Date(String(row.expires_at)).getTime() < Date.now() : false,
    };
}

export function nowIso(): string { return now(); }