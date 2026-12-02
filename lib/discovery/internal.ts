const encoder = new TextEncoder();
const MAX_AGE_SECONDS = 120;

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
