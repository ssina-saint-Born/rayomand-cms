#!/usr/bin/env node
import { buildRegistry } from "./tools/index.js";
import { loadConfig, ConfigError } from "./config.js";
import { Runtime } from "./runtime.js";
import { serveHttp, serveStdio } from "./transports.js";

const HELP = `rayomand-mcp — control a Rayomand CMS workspace from your AI agent.

Usage:
  rayomand-mcp stdio                     run over stdin/stdout (Qoder, Claude Desktop, Codex, DeepSeek)
  rayomand-mcp --http [--host H --port P] run as a Streamable HTTP service (default 127.0.0.1:8077)
  rayomand-mcp --help

Environment:
  RAYOMAND_URL      Base URL of the CMS, e.g. https://cms.example.com   (required)
  RAYOMAND_TOKEN    MCP token from Studio → Automation & MCP (rma_...)    (required)
  RAYOMAND_TIMEOUT_MS        Per-request timeout in ms (default 20000)
  RAYOMAND_RATE_PER_MINUTE   Calls allowed per minute (default 60)
  MCP_ALLOW_INSECURE=1       Allow http:// on non-local hosts (not recommended)

Create a token in Studio → Automation & MCP, then add the printed snippet to your agent.
`;

async function main(): Promise<void> {
    const argv = process.argv.slice(2);
    if (argv.includes("--help") || argv.includes("-h") || !argv.length) {
        console.log(HELP);
        return;
    }
    const mode = argv.includes("stdio") || argv.includes("--stdio") ? "stdio" : argv.includes("--http") ? "http" : "";
    if (!mode) {
        console.error("Unknown mode. Use `rayomand-mcp stdio` or `rayomand-mcp --http`.");
        process.exitCode = 2;
        return;
    }
    const flag = (name: string, fallback: string): string => {
        const index = argv.findIndex((arg) => arg === name);
        return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
    };
    try {
        const config = loadConfig(process.env);
        const runtime = new Runtime(config, buildRegistry());
        if (mode === "stdio") await serveStdio(runtime);
        else await serveHttp(runtime, { host: flag("--host", process.env.MCP_HOST || "127.0.0.1"), port: Number(flag("--port", process.env.MCP_PORT || "8077")) });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const label = error instanceof ConfigError ? "configuration" : "error";
        console.error(`[rayomand-mcp] ${label}: ${message}`);
        process.exitCode = 1;
    }
}

void main();