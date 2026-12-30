const encoder = new TextEncoder();
const MAX_AGE_SECONDS = 120;
export const MAX_DISCOVERY_PROOF_BODY_BYTES = 20_000;

function secret(): string {
  return process.env.MAIL_SESSION_SECRET || process.env.ACCESS_AUTH_KEY || process.env.AUTH_KEY || process.env.DATABASE_URL || "";
}

async function key(): Promise<CryptoKey> {
  const value = secret();
  if (!value) throw new Error("Discovery internal signing is not configured.");
  return crypto.subtle.importKey("raw", encoder.encode(value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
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

export async function signDiscoveryInternalBody(body: string): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await crypto.subtle.sign("HMAC", await key(), encoder.encode(`${timestamp}.${body}`));
  return `v1.${timestamp}.${bytesToBase64url(new Uint8Array(signature))}`;
}

export async function verifyDiscoveryInternalBody(body: string, proof: string): Promise<boolean> {
  const match = /^v1\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(proof);
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > MAX_AGE_SECONDS) return false;
  try {
    return await crypto.subtle.verify("HMAC", await key(), base64urlToBytes(match[2]), encoder.encode(`${timestamp}.${body}`));
  } catch {
    return false;
  }
}

/**
 * Verify a signed internal discovery request without consuming its body.
 * Fails closed on any invalid or oversized request.
 */
export async function verifyDiscoveryInternalRequest(
  req: Request,
  maxBytes = MAX_DISCOVERY_PROOF_BODY_BYTES,
): Promise<boolean> {
  try {
    if (req.method.toUpperCase() !== "POST") return false;
    if (req.headers.get("x-rm-internal") !== "1") return false;

    const proof = (req.headers.get("x-rm-discovery-proof") || "").trim();
    const match = /^v1\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(proof);
    if (!match) return false;
    const timestamp = Number(match[1]);
    if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > MAX_AGE_SECONDS) return false;

    if (!Number.isFinite(maxBytes) || maxBytes < 0) return false;
    const contentLength = req.headers.get("content-length");
    if (contentLength !== null) {
      const length = Number(contentLength);
      if (!Number.isFinite(length) || length < 0 || length > maxBytes) return false;
    }

    const cloned = req.clone();
    let raw = "";
    if (cloned.body) {
      const reader = cloned.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            try { await reader.cancel(); } catch { /* ignore cancel failure */ }
            return false;
          }
          chunks.push(value);
        }
      } finally {
        try { reader.releaseLock(); } catch { /* ignore release failure */ }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      raw = new TextDecoder().decode(merged);
    }
    return await verifyDiscoveryInternalBody(raw, proof);
  } catch {
    return false;
  }
}
