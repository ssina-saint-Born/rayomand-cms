export interface McpConfig {
    baseUrl: string;
    token: string;
    timeoutMs: number;
    ratePerMinute: number;
}

export class ConfigError extends Error {}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "[::1]"]);

/**
 * Configuration comes from the environment so the same binary serves Qoder,
 * Claude Desktop, Codex, DeepSeek or the installed HTTP service.
 *
 * SECURITY: MCP_ALLOW_INSECURE defaults to "0" (disabled) on non-loopback
 * hosts. Operators must explicitly set MCP_ALLOW_INSECURE=1 to allow plain
 * HTTP on non-localhost addresses — this prevents accidental token leakage
 * on production deployments that forgot TLS.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): McpConfig {
    const baseUrl = String(env.RAYOMAND_URL || env.RAYOMAND_BASE_URL || "").trim().replace(/\/+$/, "");
    const token = String(env.RAYOMAND_TOKEN || env.RAYOMAND_API_TOKEN || "").trim();
    if (!baseUrl) throw new ConfigError("RAYOMAND_URL is required, for example https://cms.example.com");
    if (!token) throw new ConfigError("RAYOMAND_TOKEN is required. Create an MCP token in Studio → Automation & MCP.");
    if (!token.startsWith("rma_")) throw new ConfigError("RAYOMAND_TOKEN must be an MCP token that starts with rma_.");

    let url: URL;
    try {
        url = new URL(baseUrl);
    } catch {
        throw new ConfigError(`RAYOMAND_URL is not a valid URL: ${baseUrl}`);
    }
    const local = LOCAL_HOSTS.has(url.hostname.replace(/^\[|\]$/g, "")) || url.hostname.endsWith(".localhost");
    // Default to secure: only allow insecure on localhost unless explicitly opted in.
    const allowInsecure = env.MCP_ALLOW_INSECURE === "1" || env.MCP_ALLOW_INSECURE === "true";
    if (url.protocol !== "https:" && !local && !allowInsecure) {
        throw new ConfigError("Refusing to send an MCP token over plain HTTP. Use an https:// URL, or set MCP_ALLOW_INSECURE=1 on a trusted network.");
    }
    return {
        baseUrl,
        token,
        timeoutMs: clamp(env.RAYOMAND_TIMEOUT_MS, 1000, 120000, 20000),
        ratePerMinute: clamp(env.RAYOMAND_RATE_PER_MINUTE, 1, 6000, 60),
    };
}

function clamp(value: string | undefined, min: number, max: number, fallback: number): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(parsed)));
}