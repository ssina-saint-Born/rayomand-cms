const encoder = new TextEncoder();

function secret(): string {
    const auth = process.env.ACCESS_AUTH_KEY || process.env.AUTH_KEY;
    if (auth && auth !== "put your unique phrase here") return auth;
    return process.env.DATABASE_URL || "";
}

function bytesToBase64url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlToBytes(value: string): Uint8Array {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function key(): Promise<CryptoKey> {
    const value = secret();
    if (!value) throw new Error("Access client signing is not configured.");
    return crypto.subtle.importKey("raw", encoder.encode(value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export function newClientToken(): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signClientToken(token: string): Promise<string> {
    const signature = await crypto.subtle.sign("HMAC", await key(), encoder.encode(token));
    return `v1.${token}.${bytesToBase64url(new Uint8Array(signature))}`;
}

export async function verifyClientToken(value: string): Promise<string | null> {
    const match = /^v1\.([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/.exec(value || "");
    if (!match) return null;
    try {
        const valid = await crypto.subtle.verify("HMAC", await key(), base64urlToBytes(match[2]), encoder.encode(match[1]));
        return valid ? match[1] : null;
    } catch {
        return null;
    }
}

export async function hashClientToken(token: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
    return bytesToBase64url(new Uint8Array(digest));
}
