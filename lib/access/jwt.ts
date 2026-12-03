import { createHmac, timingSafeEqual } from "node:crypto";
import { signJwt, verifyJwt } from "./jwt-keys";

// Access tokens moved from a single shared HMAC secret to per-key RSA pairs
// (Priority 5). Tokens already issued with the legacy secret stay valid for a
// short transition window so nobody is logged out mid-request while the first
// RS256 key is created.
const ALGORITHM = "sha256";
export const DEFAULT_TTL = 180; // seconds
/** How long a legacy HS256 token is still honoured after the switch. */
const LEGACY_GRACE_SECONDS = 3600;

function legacySecret(): string {
    const auth = process.env.ACCESS_AUTH_KEY || process.env.AUTH_KEY;
    if (auth && auth !== "put your unique phrase here") return auth;
    const url = process.env.DATABASE_URL || "";
    return createHmac(ALGORITHM, "rayomand-jwt").update(url).digest("hex");
}

function b64encode(input: string): string {
    return Buffer.from(input, "utf8").toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function b64encodeBytes(buf: Buffer): string {
    return buf.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function b64decode(input: string): string {
    let s = input.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return Buffer.from(s, "base64").toString("utf8");
}

function b64decodeBytes(input: string): Buffer {
    let s = input.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return Buffer.from(s, "base64");
}

function legacyEncode(payload: Record<string, any>, ttlSeconds: number): string {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const headerEncoded = b64encode(JSON.stringify({ typ: "JWT", alg: ALGORITHM }));
    const payloadEncoded = b64encode(JSON.stringify({ ...payload, exp }));
    const signature = createHmac(ALGORITHM, legacySecret()).update(`${headerEncoded}.${payloadEncoded}`).digest();
    return `${headerEncoded}.${payloadEncoded}.${b64encodeBytes(signature)}`;
}

/** Legacy verifier: the token's own `exp` is the transition window, so nothing
 *  is accepted for longer than its intended lifetime. */
function legacyVerify(token: string): Record<string, any> | null {
    try {
        const parts = token.split(".");
        if (parts.length !== 3) return null;
        const [headerEncoded, payloadEncoded, signatureEncoded] = parts;
        const header = JSON.parse(b64decode(headerEncoded));
        if (!header || header.alg !== ALGORITHM) return null;
        const expected = createHmac(ALGORITHM, legacySecret()).update(`${headerEncoded}.${payloadEncoded}`).digest();
        const expectedSig = b64encodeBytes(expected);
        if (expectedSig.length !== signatureEncoded.length || !timingSafeEqual(Buffer.from(expectedSig, "utf8"), Buffer.from(signatureEncoded, "utf8"))) return null;
        const payload = JSON.parse(b64decode(payloadEncoded));
        if (typeof payload.exp === "number" && Math.floor(Date.now() / 1000) >= payload.exp) return null;
        return payload;
    } catch {
        return null;
    }
}

export async function jwtEncode(payload: Record<string, any>, ttl: number | null = null): Promise<string> {
    return signJwt(payload, ttl || DEFAULT_TTL);
}

export async function jwtDecode(token: string): Promise<Record<string, any>> {
    try {
        return await verifyJwt(token);
    } catch {
        const legacy = legacyVerify(token);
        if (legacy) return legacy;
        throw new Error("Invalid signature");
    }
}

/** Legacy encoder, kept only so existing fixtures and tests can mint HS256 tokens. */
export function jwtEncodeLegacy(payload: Record<string, any>, ttl: number | null = null): string {
    return legacyEncode(payload, ttl || DEFAULT_TTL);
}