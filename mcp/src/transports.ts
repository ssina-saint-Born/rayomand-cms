import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";
import type { Runtime } from "./runtime.js";

const MAX_BODY_BYTES = 12 * 1024 * 1024;

/** Mode 1: local agents (Qoder, Claude Desktop, Codex, DeepSeek) over stdin/stdout. */
export async function serveStdio(runtime: Runtime): Promise<void> {
    await runtime.resolveIdentity();
    const transport = new StdioServerTransport();
    await createServer(runtime).connect(transport);
    console.error(`[rayomand-mcp] stdio ready (${runtime.client.config.baseUrl})`);
}

/** Mode 2: Streamable HTTP, default 127.0.0.1:8077 (reverse-proxy it for remote agents). */
export async function serveHttp(runtime: Runtime, options: { host: string; port: number }): Promise<void> {
    const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
        try {
            await handle(runtime, req, res);
        } catch (error) {
            if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "internal", message: error instanceof Error ? error.message : String(error) }));
        }
    });
    await new Promise<void>((resolve) => server.listen(options.port, options.host, resolve));
    console.error(`[rayomand-mcp] http ready on http://${options.host}:${options.port}/mcp (token required)`);
}

async function handle(runtime: Runtime, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/healthz") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, cms: runtime.client.config.baseUrl }));
        return;
    }
    if (url.pathname !== "/mcp") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
    }
    const origin = req.headers.origin;
    res.setHeader("access-control-allow-origin", origin || "*");
    res.setHeader("access-control-allow-headers", "content-type, authorization, mcp-protocol-version");
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("access-control-expose-headers", "mcp-session-id");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    const body = req.method === "POST" ? await readJsonBody(req) : undefined;
    const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableDnsRebindingProtection: true,
        allowedHosts: [req.headers.host || "localhost"],
        allowedOrigins: origin ? [origin] : [],
    });
    res.on("close", () => { void transport.close().catch(() => {}); });
    await createServer(runtime).connect(transport);
    await transport.handleRequest(req, res, body);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) { reject(new Error("Request body too large")); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (!chunks.length) { resolve(undefined); return; }
            try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
            catch { reject(new Error("Invalid JSON body")); }
        });
        req.on("error", reject);
    });
}