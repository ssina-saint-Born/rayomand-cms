import { cookies } from "next/headers";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { hashClientToken, newClientToken, signClientToken, verifyClientToken } from "./client-token";

const CLIENT_COOKIE = "access_client";
const CLIENT_HEADER = "x-rm-access-client";

type ParsedIp = { version: 4 | 6; parts: number[] };
type TrustedProxy = ParsedIp & { prefix: number };

function parseIp(value: string): ParsedIp | null {
    let text = value.trim().toLowerCase();
    if (!text || text.includes("%")) return null;
    const version = isIP(text);
    if (version === 4) return { version, parts: text.split(".").map(Number) };
    if (version !== 6) return null;

    if (text.startsWith("::ffff:") && isIP(text.slice(7)) === 4)
        return { version: 4, parts: text.slice(7).split(".").map(Number) };

    const lastColon = text.lastIndexOf(":");
    const tail = text.slice(lastColon + 1);
    if (tail.includes(".") && isIP(tail) === 4) {
        const [a, b, c, d] = tail.split(".").map(Number);
        const high = ((a << 8) | b).toString(16);
        const low = ((c << 8) | d).toString(16);
        text = `${text.slice(0, lastColon)}${high}:${low}`;
    }

    const halves = text.split("::");
    if (halves.length > 2) return null;
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    if (left.some((part) => !/^[0-9a-f]{1,4}$/.test(part)) || right.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
    const groups = halves.length === 2 ? [...left, ...Array(missing).fill("0"), ...right] : left;
    return { version: 6, parts: groups.map((part) => parseInt(part, 16)) };
}

function trustedProxies(): TrustedProxy[] {
    return (process.env.RAYOMAND_TRUSTED_PROXIES || "")
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
            const [address, prefixText] = entry.split("/");
            const parsed = parseIp(address || "");
            if (!parsed) return null;
            const prefix = prefixText === undefined ? (parsed.version === 4 ? 32 : 128) : Number(prefixText);
            if (!Number.isInteger(prefix) || prefix < 0 || prefix > (parsed.version === 4 ? 32 : 128)) return null;
            return { ...parsed, prefix };
        })
        .filter((entry): entry is TrustedProxy => entry !== null);
}

function isTrustedProxy(ip: string, rules: TrustedProxy[]): boolean {
    const parsed = parseIp(ip);
    if (!parsed) return false;
    return rules.some((rule) => {
        if (rule.version !== parsed.version) return false;
        const bits = rule.prefix;
        const full = Math.floor(bits / 8);
        const remainder = bits % 8;
        for (let index = 0; index < full; index++) if (rule.parts[index] !== parsed.parts[index]) return false;
        if (!remainder) return true;
        const mask = 256 - (1 << (8 - remainder));
        return (rule.parts[full] & mask) === (parsed.parts[full] & mask);
    });
}

function forwardedClient(value: string, rules: TrustedProxy[]): string | null {
    if (!rules.length) return null;
    const chain = value.split(",").map((entry) => entry.trim());
    if (!chain.length || chain.some((entry) => !parseIp(entry)) || !isTrustedProxy(chain[chain.length - 1], rules)) return null;
    for (let index = chain.length - 1; index >= 0; index--) if (!isTrustedProxy(chain[index], rules)) return chain[index];
    return chain[0];
}

async function cookieToken(): Promise<string | null> {
    try {
        const jar = cookies();
        const existing = await verifyClientToken(jar.get(CLIENT_COOKIE)?.value || "");
        if (existing) return existing;
        const token = newClientToken();
        jar.set(CLIENT_COOKIE, await signClientToken(token), {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/",
            maxAge: 400 * 86400,
        });
        return token;
    } catch {
        return null;
    }
}

export async function getClientDeviceToken(): Promise<string | null> {
    const headers = await headersSafe();
    const fromHeader = await verifyClientToken(headers?.get(CLIENT_HEADER) || "");
    return fromHeader || cookieToken();
}

export async function getClientIp(): Promise<string | null> {
    const headers = await headersSafe();
    const rules = trustedProxies();
    const forwarded = forwardedClient(headers?.get("x-forwarded-for") || "", rules);
    if (forwarded) return forwarded;
    const device = await getClientDeviceToken();
    return device ? `c:${device}` : null;
}

async function headersSafe(): Promise<Headers | null> {
    try {
        const { headers } = await import("next/headers");
        return await headers();
    } catch {
        return null;
    }
}

export function scopeLabel(scope: string | null): string {
    if (!scope) return "-";
    if (scope.startsWith("c:")) return "device-" + createHash("sha256").update(scope).digest("hex").slice(0, 12);
    return scope;
}

export { hashClientToken };
