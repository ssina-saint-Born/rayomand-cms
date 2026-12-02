import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runTool, type ToolDefinition } from "./toolkit.js";
import type { Runtime } from "./runtime.js";

const SERVER_NAME = "rayomand-cms";
const SERVER_VERSION = "1.0.0";

/**
 * One server instance per connection: the MCP SDK owns its transports, and a
 * stateless HTTP deployment serves every request with a fresh instance.
 */
export function createServer(runtime: Runtime): McpServer {
    const server = new McpServer(
        { name: SERVER_NAME, version: SERVER_VERSION },
        {
            instructions:
                "Rayomand CMS automation. Call system.whoami first to confirm the token and its scopes. " +
                "Every write supports dry_run=true to preview the request, and every destructive tool requires confirm=true. " +
                "All calls are recorded in the Studio audit log.",
        },
    );

    for (const definition of runtime.registry.list()) {
        registerTool(server, runtime, definition);
    }
    return server;
}

function registerTool(server: McpServer, runtime: Runtime, definition: ToolDefinition): void {
    const title = definition.title || definition.name;
    const description = [
        definition.description,
        definition.destructive ? "Destructive: requires confirm=true." : undefined,
        `Scope: ${definition.scope}.`,
    ].filter(Boolean).join(" ");

    server.registerTool(
        definition.name,
        { title, description, inputSchema: definition.inputSchema as any },
        async (args: any) => {
            await runtime.resolveIdentity();
            const payload = await runTool(definition, args ?? {}, runtime.context(), runtime.rateLimiter());
            const text = JSON.stringify(payload ?? null, null, 2);
            const structured = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : { result: payload ?? null };
            return { content: [{ type: "text" as const, text }], structuredContent: structured };
        },
    );
}