import { getAccessSection, setAccessSection } from "./settings";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Gateway option key. setAccessSection prepends "access_", so this yields the
// final `access_gateway_<class>` option name.
export function optionKeyFor(cls: string): string {
    return `gateway_${cls.toLowerCase()}`;
}

// Keys that hold sensitive credentials and must be encrypted at rest.
const SENSITIVE_GATEWAY_KEYS = new Set([
    "api_key",
    "username",
    "password",
    "sender",
    "source_number",
    "access_key",
    "secret_key",
    "token",
    "bot_token",
    "api_token",
    "line_number",
]);

function gatewayEncryptionKey(): Buffer {
    // Derive a dedicated key from the environment; fail closed if missing.
    const material = (process.env.GATEWAY_SECRET_KEY || process.env.MAIL_SECRET_KEY || process.env.MAIL_SESSION_SECRET || "").trim();
    if (!material) {
        throw new Error("GATEWAY_SECRET_KEY (or MAIL_SECRET_KEY/MAIL_SESSION_SECRET) must be set for encrypted gateway credentials.");
    }
    return createHash("sha256").update("gateway-envelope:" + material).digest();
}

export function sealGatewaySecret(plain: string): string {
    if (!plain) return "";
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", gatewayEncryptionKey(), iv);
    const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ["v1", iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(":");
}

export function openGatewaySecret(sealed: string): string {
    if (!sealed) return "";
    const parts = sealed.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
        // Not our encrypted format — assume legacy plaintext for backward compatibility.
        return sealed;
    }
    try {
        const iv = Buffer.from(parts[1], "base64");
        const tag = Buffer.from(parts[2], "base64");
        const data = Buffer.from(parts[3], "base64");
        const decipher = createDecipheriv("aes-256-gcm", gatewayEncryptionKey(), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    }
    catch {
        // Decryption failed — treat as plaintext (legacy) and return as-is.
        return sealed;
    }
}

// Encrypt sensitive fields in a gateway config object before saving.
function encryptGatewayConfig(config: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = { ...config };
    for (const key of Object.keys(out)) {
        if (SENSITIVE_GATEWAY_KEYS.has(key.toLowerCase()) && typeof out[key] === "string") {
            out[key] = sealGatewaySecret(out[key]);
        }
    }
    return out;
}

// Decrypt sensitive fields when reading a gateway config object.
function decryptGatewayConfig(config: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = { ...config };
    for (const key of Object.keys(out)) {
        if (SENSITIVE_GATEWAY_KEYS.has(key.toLowerCase()) && typeof out[key] === "string") {
            out[key] = openGatewaySecret(out[key]);
        }
    }
    return out;
}

export async function getGatewayOptions(cls: string): Promise<Record<string, any>> {
    const raw = await getAccessSection(optionKeyFor(cls));
    return decryptGatewayConfig(raw);
}

export async function getGatewayOption(cls: string, key: string, fallback: any = null): Promise<any> {
    const o = await getGatewayOptions(cls);
    return o[key] !== undefined ? o[key] : fallback;
}

export async function setGatewayOption(cls: string, patch: Record<string, any>): Promise<void> {
    await setAccessSection(optionKeyFor(cls), encryptGatewayConfig(patch));
}

// Parse a template code and its variables from a message.
export function parsePattern(message: string): { code: string; vars: Record<string, string> } {
    const result: { code: string; vars: Record<string, string> } = { code: "", vars: {} };
    const normalized = String(message).replace(/\r\n|\n/g, "~");
    for (const part of normalized.split("~")) {
        const idx = part.indexOf(":");
        if (idx < 0)
            continue;
        const key = part.slice(0, idx).trim().replace(/[{}%\s]/g, "");
        const value = part.slice(idx + 1).trim();
        if (key === "pattern")
            result.code = value;
        else if (key)
            result.vars[key] = value;
    }
    return result;
}

export function isPatternMessage(message: string): boolean {
    return String(message || "").startsWith("pattern:");
}

// Private / reserved IPv4 ranges that must never be reached by outbound calls
// unless explicitly allowlisted for local testing (via GATEWAY_SSRF_ALLOWLIST).
const PRIVATE_IPV4_RANGES = [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "0.0.0.0/8",
] as const;

function ipInCidr(ip: string, cidr: string): boolean {
    const [rangeIp, bits] = cidr.split("/");
    const mask = parseInt(bits, 10);
    const ipParts = ip.split(".").map(Number);
    const rangeParts = rangeIp.split(".").map(Number);
    if (ipParts.length !== 4 || rangeParts.length !== 4) return false;
    let ipNum = 0, rangeNum = 0;
    for (let i = 0; i < 4; i++) {
        ipNum = (ipNum << 8) + ipParts[i];
        rangeNum = (rangeNum << 8) + rangeParts[i];
    }
    const maskNum = mask === 0 ? 0 : ~((1 << (32 - mask)) - 1);
    return (ipNum & maskNum) === (rangeNum & maskNum);
}

async function checkSsrfGuard(url: string): Promise<void> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    }
    catch {
        throw new Error(`آدرس مقصد نامعتبر است: ${url}`);
    }
    // Only allow HTTP/HTTPS
    if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error(`پروتکل نامجاز: ${parsed.protocol}. فقط HTTP و HTTPS مجاز هستند.`);
    }
    const hostname = parsed.hostname;
    // Resolve hostname to IPs
    const { default: dns } = await import("node:dns/promises");
    let addresses: string[];
    try {
        addresses = await dns.resolve4(hostname);
    }
    catch {
        // If resolution fails, let the fetch fail naturally — don't block on DNS errors.
        return;
    }
    // Check allowlist from env (comma-separated CIDRs or hostnames)
    const allowlist = (process.env.GATEWAY_SSRF_ALLOWLIST || "").split(",").map(s => s.trim()).filter(Boolean);
    for (const entry of allowlist) {
        if (entry.includes("/")) {
            // CIDR allowlist
            for (const ip of addresses) {
                if (ipInCidr(ip, entry)) return;
            }
        } else {
            // Hostname allowlist (exact match)
            if (hostname === entry || hostname.endsWith("." + entry)) return;
        }
    }
    // Block private/reserved ranges
    for (const ip of addresses) {
        for (const cidr of PRIVATE_IPV4_RANGES) {
            if (ipInCidr(ip, cidr)) {
                throw new Error(`SSRF guard: مقصد ${hostname} (${ip}) در بازه IP خصوصی/محجوز قرار دارد و مجاز نیست.`);
            }
        }
    }
}

// POST a request and parse its JSON response.
export async function curlPost(url: string, data?: string | null, headers: string[] = []): Promise<any> {
    await checkSsrfGuard(url);
    const finalHeaders = headers.length ? headers : ["Accept: application/json"];
    const res = await fetch(url, {
        method: "POST",
        headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...headerList(finalHeaders) },
        body: data ?? undefined,
        signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!text)
        throw new Error(`کد ${res.status}: پاسخی از ${url} دریافت نشد.`);
    try {
        return JSON.parse(text);
    }
    catch {
        throw new Error(`کد ${res.status}: پاسخ دریافت شده معتبر نمی‌باشد.`);
    }
}

function headerList(headers: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const h of headers) {
        const idx = h.indexOf(":");
        if (idx > 0)
            out[h.slice(0, idx).trim()] = h.slice(idx + 1).trim();
    }
    return out;
}