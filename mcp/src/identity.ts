import { cmsError } from "./errors.js";
import type { CmsClient } from "./client.js";

export interface McpIdentity {
    cms: string;
    token: { id: number; name: string; scopes: string[] };
    user: { id: number; username: string; display_name: string; role: string };
}

/** Proves the token works and reports what it is allowed to do. */
export async function loadIdentity(client: CmsClient): Promise<McpIdentity> {
    const response = await client.call("GET", "/api/mcp/whoami");
    const payload = response.data as Partial<McpIdentity>;
    if (!payload?.token || !Array.isArray(payload.token.scopes) || !payload.user) {
        throw cmsError(response.status, "Unexpected response from /api/mcp/whoami", payload);
    }
    return payload as McpIdentity;
}