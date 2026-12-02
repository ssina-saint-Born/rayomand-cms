import { z } from "zod";
import type { ToolDefinition, ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, limitField, queryField } from "./common.js";

export function registerSystemTools(registry: ToolRegistry): void {
    registry.register({
        name: "system.whoami",
        title: "Who am I",
        description: "Report the CMS version, the authenticated user and the scopes this MCP token is allowed to use. Call this first.",
        scope: "system:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/mcp/whoami" }),
        present: (data: any) => ({
            cms: data?.cms ?? "Rayomand CMS",
            user: data?.user ?? null,
            token: data?.token ?? null,
            scopes: data?.token?.scopes ?? [],
        }),
    });

    registry.register({
        name: "system.health",
        title: "CMS health",
        description: "Check that the CMS answers and report basic health information.",
        scope: "system:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/content/health" }),
    });

    registry.register({
        name: "system.audit.list",
        title: "Recent automation activity",
        description: "Read the most recent MCP tool calls recorded for this workspace (administrators only).",
        scope: "system:read",
        inputSchema: { limit: limitField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/mcp/audit", query: { limit: args.limit, ...args.query } }),
        present: (data: any) => ({ items: data?.items ?? [], total: data?.total ?? 0 }),
    });
}