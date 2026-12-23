import { getAccessSection, setAccessSection } from "./settings";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { redactSecrets, safeFetch, validateOutboundUrl } from "../sms/ssrf";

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

// Unified outbound guard: HTTPS-only by default, DNS-resolved IPv4+IPv6
// private/reserved blocking, userinfo rejection and GATEWAY_SSRF_ALLOWLIST via
// lib/sms/ssrf.ts (leaf module, no circular import).
async function checkSsrfGuard(url: string): Promise<URL> {
    try {
        return await validateOutboundUrl(url);
    }
    catch (e: any) {
        throw new Error(redactSecrets(String(e?.message || "آدرس مقصد نامجاز است.")));
    }
}

// POST a request and parse its JSON response.
export async function curlPost(url: string, data?: string | null, headers: string[] = []): Promise<any> {
    const finalHeaders = headers.length ? headers : ["Accept: application/json"];
    let res: { statusCode: number; bodyText: string };
    try {
        const validated = await checkSsrfGuard(url);
        res = await safeFetch(validated, {
            method: "POST",
            headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...headerList(finalHeaders) },
            body: data ?? undefined,
            timeoutMs: 8000,
        });
    }
    catch (e: any) {
        throw new Error(redactSecrets(String(e?.message || "درخواست خروجی ناموفق بود.")));
    }
    const text = res.bodyText;
    if (!text)
        throw new Error(`کد ${res.statusCode}: پاسخی از مقصد دریافت نشد.`);
    try {
        return JSON.parse(text);
    }
    catch {
        throw new Error(`کد ${res.statusCode}: پاسخ دریافت شده معتبر نمی‌باشد.`);
    }
}

const BLOCKED_HOP_BY_HOP = new Set(["host", "content-length", "transfer-encoding", "connection", "keep-alive", "proxy-connection", "te", "trailer", "upgrade"]);

function headerList(headers: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const h of headers) {
        const idx = h.indexOf(":");
        if (idx <= 0)
            continue;
        const name = h.slice(0, idx).trim();
        const value = h.slice(idx + 1).trim();
        if (!/^[A-Za-z0-9-]+$/.test(name) || /[\r\n\0]/.test(name) || /[\r\n\0]/.test(value))
            throw new Error("Outbound header contains invalid characters.");
        if (BLOCKED_HOP_BY_HOP.has(name.toLowerCase()))
            throw new Error(`Outbound hop-by-hop header is not allowed: ${name}`);
        out[name] = value;
    }
    return out;
}