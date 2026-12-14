import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { ToolError } from "../errors.js";
import { confirm, dryRun } from "./common.js";
import type { HttpMethod } from "../client.js";

/** Routes this escape hatch may reach. Anything outside the list is rejected. */
const ALLOWED_PREFIXES = [
    "/content/", "/commerce/", "/assembly/", "/learning/", "/discovery/", "/mail/", "/webmail/",
    "/media-care/", "/modeling/", "/downloads/", "/storefront/",
];

// Sensitive administrative/security/payment/auth endpoints that the escape hatch must NEVER reach.
const BLOCKED_SEGMENTS = [
    "/api/mcp/tokens", "/api/auth/", "/api/access/", "/auth/", "/api/mobile/auth",
    "/api/admin/", "/api/security/", "/api/mcp/", "/api/access/settings/", "/api/storefront/payments/", "/api/webmail/",
];

/** Minimum scope required to use the escape hatch. '*' is explicitly disallowed. */
const REQUIRED_SCOPE = "api:request";

export function registerPassthroughTools(registry: ToolRegistry): void {
    registry.register({
        name: "api.request", title: "Direct API request",
        description: "Call CMS REST endpoints directly. Requires a token with the 'api:request' scope. Only the explicitly allowed routes below are reachable; sensitive admin/security/payment/auth endpoints are blocked.",
        scope: REQUIRED_SCOPE,
        inputSchema: {
            method: z.enum(["GET", "POST", "PATCH", "DELETE"]),
            path: z.string().min(1).describe("Absolute path, for example /commerce/products."),
            query: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
            body: z.record(z.any()).optional(),
            destructive: z.boolean().optional().describe("Mark true for delete or irreversible calls; they then require confirm."),
            confirm,
            dry_run: dryRun,
        },
        plan: (args) => ({ method: args.method as HttpMethod, path: args.path, query: args.query, body: args.body }),
        guard: (args: any) => {
            const path = String(args.path || "");
            if (!path.startsWith("/") || path.startsWith("//")) {
                throw new ToolError("INVALID_ARGUMENTS", 400, "path must be an absolute path starting with a single slash, for example /commerce/products.");
            }
            // GET is allowed on all routes (read-only). Mutating calls only on allowlist.
            if (args.method !== "GET") {
                const allowed = ALLOWED_PREFIXES.some(
                    (prefix) => path === prefix.replace(/\/$/, "") || path.startsWith(prefix) || path.startsWith(`/api${prefix}`),
                );
                if (!allowed) {
                    throw new ToolError("INVALID_ARGUMENTS", 403, `api.request may only write to known CMS routes. ${path} is outside the allowlist.`);
                }
            }
            if (BLOCKED_SEGMENTS.some((segment) => path.startsWith(segment))) {
                throw new ToolError("INVALID_ARGUMENTS", 403, `${path} is not reachable through the MCP escape hatch.`);
            }
            if (args.destructive === true && args.confirm !== true) {
                throw new ToolError("CONFIRM_REQUIRED", 400, "This direct call was marked destructive. Call it again with confirm=true.");
            }
        },
        present: (data: unknown) => ({ data }),
    });
}

export function isPassthroughAllowed(method: string, path: string): boolean {
    if (method === "GET") return true;
    return ALLOWED_PREFIXES.some(
        (prefix) => path === prefix.replace(/\/$/, "") || path.startsWith(prefix) || path.startsWith(`/api${prefix}`),
    ) && !BLOCKED_SEGMENTS.some((segment) => path.startsWith(segment));
}