import net from "node:net";
import dns from "node:dns/promises";

export interface OutboundGuardOptions {
    allowInsecureHttp?: boolean;
}

export interface SafeFetchResult {
    statusCode: number;
    bodyText: string;
    contentType: string;
}

const MAX_RESPONSE_BYTES = 256 * 1024;

// Private, loopback, link-local, CGNAT, multicast, metadata and reserved IPv4.
const BLOCKED_IPV4: [number, number][] = [
    [ipv4ToInt("0.0.0.0"), 8],
    [ipv4ToInt("10.0.0.0"), 8],
    [ipv4ToInt("100.64.0.0"), 10],
    [ipv4ToInt("127.0.0.0"), 8],
    [ipv4ToInt("169.254.0.0"), 16],
    [ipv4ToInt("172.16.0.0"), 12],
    [ipv4ToInt("192.0.0.0"), 24],
    [ipv4ToInt("192.0.2.0"), 24],
    [ipv4ToInt("192.168.0.0"), 16],
    [ipv4ToInt("198.18.0.0"), 15],
    [ipv4ToInt("198.51.100.0"), 24],
    [ipv4ToInt("203.0.113.0"), 24],
    [ipv4ToInt("224.0.0.0"), 4],
    [ipv4ToInt("240.0.0.0"), 4],
];

function ipv4ToInt(ip: string): number {
    const parts = ip.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
        return -1;
    return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function ipv4Blocked(ip: string): boolean {
    const value = ipv4ToInt(ip);
    if (value < 0)
        return true;
    for (const [range, bits] of BLOCKED_IPV4) {
        const mask = bits === 0 ? 0 : (~((1 << (32 - bits)) - 1)) >>> 0;
        if ((value & mask) === (range & mask))
            return true;
    }
    return false;
}

function ipv4InCidr(ip: string, cidr: string): boolean {
    const [rangeIp, bitsRaw] = cidr.split("/");
    const bits = parseInt(bitsRaw, 10);
    const ipNum = ipv4ToInt(ip);
    const rangeNum = ipv4ToInt(rangeIp);
    if (ipNum < 0 || rangeNum < 0 || !Number.isFinite(bits) || bits < 0 || bits > 32)
        return false;
    const mask = bits === 0 ? 0 : (~((1 << (32 - bits)) - 1)) >>> 0;
    return (ipNum & mask) === (rangeNum & mask);
}

// Expand an IPv6 literal to a 128-bit BigInt, returning null when malformed.
function ipv6ToBigInt(raw: string): bigint | null {
    const input = String(raw || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (!input || !input.includes(":"))
        return null;
    let text = input;
    // Dotted-quad suffix (e.g. ::ffff:127.0.0.1) — convert to two hex groups.
    const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) {
        const v4 = ipv4ToInt(dotted[1]);
        if (v4 < 0)
            return null;
        text = text.slice(0, text.length - dotted[1].length) + ((v4 >>> 16) & 0xffff).toString(16) + ":" + (v4 & 0xffff).toString(16);
    }
    const halves = text.split("::");
    if (halves.length > 2)
        return null;
    const head = halves[0] ? halves[0].split(":") : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const missing = 8 - (head.length + tail.length);
    if (halves.length === 1 && missing !== 0)
        return null;
    if (missing < 0)
        return null;
    const groups = [...head, ...Array(halves.length === 2 ? Math.max(0, missing) : 0).fill("0"), ...tail];
    if (groups.length !== 8)
        return null;
    let value = BigInt(0);
    for (const g of groups) {
        if (!/^[0-9a-f]{1,4}$/.test(g))
            return null;
        value = (value << BigInt(16)) | BigInt(parseInt(g, 16));
    }
    return value;
}

// Extract an embedded IPv4 address from IPv4-mapped (::ffff:0:0/96) or
// NAT64 (64:ff9b::/96) forms.
function embeddedIpv4FromIpv6(raw: string): string | null {
    const value = ipv6ToBigInt(raw);
    if (value === null)
        return null;
    const high96 = value >> BigInt(32);
    const mappedPrefix = BigInt(0xffff);
    const nat64Prefix = BigInt("0x64ff9b0000000000000000");
    if (high96 === mappedPrefix || high96 === nat64Prefix) {
        const v4 = Number(value & BigInt(0xffffffff));
        return `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`;
    }
    return null;
}

function ipv6Blocked(raw: string): boolean {
    const value = ipv6ToBigInt(raw);
    if (value === null)
        return true;
    const embedded = embeddedIpv4FromIpv6(raw);
    if (embedded && ipv4Blocked(embedded))
        return true;
    const zero = BigInt(0);
    const one = BigInt(1);
    // Unspecified (::) and loopback (::1)
    if (value === zero || value === one)
        return true;
    const prefix = (bits: number) => value >> BigInt(128 - bits);
    // Unique local fc00::/7 → top 7 bits 1111110
    if (prefix(7) === BigInt(0b1111110))
        return true;
    // Link-local fe80::/10 → top 10 bits 1111111010
    if (prefix(10) === BigInt(0b1111111010))
        return true;
    // Site-local fec0::/10 → top 10 bits 1111111011
    if (prefix(10) === BigInt(0b1111111011))
        return true;
    // Multicast ff00::/8
    if (prefix(8) === BigInt(0xff))
        return true;
    // Documentation 2001:db8::/32
    if (prefix(32) === BigInt("0x20010db8"))
        return true;
    // Discard-only 100::/64
    if ((value >> BigInt(64)) === (BigInt("0x100") << BigInt(48)))
        return true;
    return false;
}

function ipv6InCidr(ip: string, cidr: string): boolean {
    const [range, bitsRaw] = cidr.split("/");
    const bits = parseInt(bitsRaw, 10);
    const ipVal = ipv6ToBigInt(ip);
    const rangeVal = ipv6ToBigInt(range);
    if (ipVal === null || rangeVal === null || !Number.isFinite(bits) || bits < 0 || bits > 128)
        return false;
    if (bits === 0)
        return true;
    const shift = BigInt(128 - bits);
    return (ipVal >> shift) === (rangeVal >> shift);
}

export function isBlockedAddress(ip: string): boolean {
    const family = net.isIP(ip);
    if (family === 4)
        return ipv4Blocked(ip);
    if (family === 6)
        return ipv6Blocked(ip);
    return true;
}

function allowlistEntries(): string[] {
    return (process.env.GATEWAY_SSRF_ALLOWLIST || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function hostnameAllowlisted(hostname: string, entries: string[]): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    for (const entry of entries) {
        if (entry.includes("/") || net.isIP(entry))
            continue;
        if (host === entry || host.endsWith("." + entry))
            return true;
    }
    return false;
}

function addressAllowlisted(ip: string, entries: string[]): boolean {
    const family = net.isIP(ip);
    for (const entry of entries) {
        if (entry.includes("/")) {
            if (family === 4 && entry.indexOf(":") === -1 && ipv4InCidr(ip, entry))
                return true;
            if (family === 6 && entry.indexOf(":") !== -1 && ipv6InCidr(ip, entry))
                return true;
        }
        else if (net.isIP(entry) === family && entry === ip.toLowerCase()) {
            return true;
        }
    }
    return false;
}

// Validate a URL before any outbound request. Throws on any violation.
export async function validateOutboundUrl(rawUrl: string, opts: OutboundGuardOptions = {}): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(String(rawUrl || "").trim());
    }
    catch {
        throw new Error("Outbound URL is not a valid URL.");
    }
    if (parsed.username || parsed.password)
        throw new Error("Outbound URL must not embed credentials (userinfo).");
    const entries = allowlistEntries();
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
        throw new Error("Only HTTPS URLs are allowed for SMS providers.");
    if (parsed.protocol === "http:" && !opts.allowInsecureHttp && !hostnameAllowlisted(parsed.hostname, entries))
        throw new Error("Insecure HTTP is disabled; enable allowInsecureHttp for local/allowlisted testing gateways.");
    if (parsed.port && !/^\d{1,5}$/.test(parsed.port))
        throw new Error("Outbound URL port is invalid.");

    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (!host)
        throw new Error("Outbound URL hostname is empty.");

    // Hostname allowlist (explicit operator opt-in for internal/test hosts).
    if (hostnameAllowlisted(host, entries))
        return parsed;

    let addresses: string[] = [];
    const literalFamily = net.isIP(host);
    if (literalFamily) {
        addresses = [host];
    }
    else {
        try {
            const results = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
            const v4 = results[0].status === "fulfilled" ? results[0].value : [];
            const v6 = results[1].status === "fulfilled" ? results[1].value : [];
            addresses = [...(v4 || []), ...(v6 || [])];
        }
        catch {
            addresses = [];
        }
        if (!addresses.length)
            throw new Error(`SSRF guard: DNS resolution failed for ${host}.`);
    }

    // An allowlisted address/CIDR permits only when every resolved address is
    // explicitly allowed; a public+private mix is rejected.
    if (addresses.every((ip) => addressAllowlisted(ip, entries)))
        return parsed;

    for (const ip of addresses) {
        if (isBlockedAddress(ip))
            throw new Error(`SSRF guard: ${host} resolves to a private/reserved address and is not allowed.`);
    }
    return parsed;
}

// Fetch with redirects disabled, bounded timeout and a hard response-size cap.
export async function safeFetch(
    url: URL,
    init: RequestInit & { timeoutMs?: number; maxBytes?: number } = {},
): Promise<SafeFetchResult> {
    const timeoutMs = Math.min(20000, Math.max(1000, Number(init.timeoutMs) || 8000));
    const maxBytes = Math.max(1024, Math.min(MAX_RESPONSE_BYTES, Number(init.maxBytes) || MAX_RESPONSE_BYTES));
    const { timeoutMs: _t, maxBytes: _m, ...requestInit } = init;
    let res: Response;
    try {
        res = await fetch(url.toString(), {
            ...requestInit,
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs),
        });
    }
    catch (e: any) {
        const name = String(e?.name || "");
        if (name === "TimeoutError" || name === "AbortError")
            throw new Error(`Request timed out after ${timeoutMs} ms.`);
        throw new Error(`Request failed: ${String(e?.message || "network error")}`);
    }
    const bodyText = await readCappedBody(res, maxBytes);
    return {
        statusCode: res.status,
        bodyText,
        contentType: res.headers.get("content-type") || "",
    };
}

async function readCappedBody(res: Response, maxBytes: number): Promise<string> {
    if (!res.body)
        return "";
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (value) {
                total += value.byteLength;
                if (total > maxBytes) {
                    try { await reader.cancel(); } catch { /* ignore */ }
                    throw new Error("Provider response exceeded the maximum allowed size.");
                }
                chunks.push(value);
            }
        }
    }
    finally {
        try { reader.releaseLock(); } catch { /* ignore */ }
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

// Strip credentials, query strings and fragments before a URL appears in logs.
export function redactUrl(input: string): string {
    try {
        const url = new URL(String(input));
        url.username = "";
        url.password = "";
        url.search = "";
        url.hash = "";
        return url.toString();
    }
    catch {
        return String(input || "").replace(/([?&][^=\s&]+)=([^&\s]*)/g, "$1=***");
    }
}

// Remove secret values and URL query tokens from arbitrary error text.
export function redactSecrets(text: string, secrets: string[] = []): string {
    let out = String(text ?? "");
    for (const secret of secrets) {
        const value = String(secret || "");
        if (value.length >= 3) {
            out = out.split(value).join("***");
            try {
                const encoded = encodeURIComponent(value);
                if (encoded !== value)
                    out = out.split(encoded).join("***");
            }
            catch { /* ignore */ }
        }
    }
    out = out.replace(/([?&][^=\s&]+)=([^&\s]*)/g, "$1=***");
    out = out.replace(/(https?:\/\/)[^\s'"]+/gi, (m) => redactUrl(m));
    out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***");
    return out.slice(0, 500);
}
