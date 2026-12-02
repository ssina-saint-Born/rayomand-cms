import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

export function discoveryHostname(value: string): string {
  return value.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

export function isLoopbackDiscoveryHost(value: string): boolean {
  const host = discoveryHostname(value);
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0:0:0:0:0:0:0:1";
}

function ipv4FromMapped(value: string): string {
  const match = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
  return match ? match[1] : value;
}

export function isPrivateDiscoveryAddress(value: string): boolean {
  const host = ipv4FromMapped(discoveryHostname(value));
  if (isIP(host) === 6) {
    if (host === "::" || host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("ff")) return true;
    if (host.startsWith("2001:db8:") || host.startsWith("64:ff9b:") || host.startsWith("2001:20:")) return true;
    const first = host.slice(0, 4);
    if (first >= "fe80" && first <= "febf") return true;
  }
  if (isIP(host) !== 4) return false;
  const octets = host.split(".").map(Number);
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0) || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && octets[2] === 100)
    || (a === 203 && b === 0 && octets[2] === 113);
}

function validateDiscoveryUrlShape(url: URL, allowLoopback: boolean): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only HTTP(S) URLs are supported.");
  if (url.username || url.password) throw new Error("URL credentials are not supported.");
  const host = discoveryHostname(url.hostname);
  if (!host) throw new Error("A hostname is required.");
  if (isLoopbackDiscoveryHost(host)) {
    if (!allowLoopback) throw new Error("Loopback destinations are not allowed.");
    return;
  }
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost") || (!host.includes(".") && isIP(host) === 0))
    throw new Error("Private network destinations are not allowed.");
  if (isIP(host) && isPrivateDiscoveryAddress(host)) throw new Error("Private network destinations are not allowed.");
}

async function resolvePublicAddress(url: URL, allowLoopback: boolean): Promise<{ address: string; family: number }> {
  validateDiscoveryUrlShape(url, allowLoopback);
  const host = discoveryHostname(url.hostname);
  if (isIP(host)) {
    if (!allowLoopback && isPrivateDiscoveryAddress(host)) throw new Error("Private network destinations are not allowed.");
    return { address: host, family: isIP(host) };
  }
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length) throw new Error("The destination has no network addresses.");
  const loopbackHost = isLoopbackDiscoveryHost(host);
  for (const entry of addresses) {
    const address = discoveryHostname(entry.address);
    if (loopbackHost) {
      if (address === "127.0.0.1" || address === "::1") return { address, family: entry.family };
      continue;
    }
    if (isPrivateDiscoveryAddress(address)) continue;
    return { address, family: entry.family };
  }
  throw new Error("Private network destinations are not allowed.");
}

export async function assertPublicDiscoveryUrl(url: URL, allowLoopback = false): Promise<void> {
  await resolvePublicAddress(url, allowLoopback);
}

export interface DiscoveryHttpResponse {
  status: number;
  headers: Headers;
  body: string;
  finalUrl: URL;
}

export interface DiscoveryHttpRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  allowLoopback?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

function readBoundedResponse(response: IncomingMessage, maxBytes: number, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const abort = () => reject(new Error("The request timed out."));
    signal.addEventListener("abort", abort, { once: true });
    response.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > maxBytes) {
        signal.removeEventListener("abort", abort);
        response.destroy();
        reject(new Error("The response exceeded the size limit."));
        return;
      }
      chunks.push(chunk);
    });
    response.on("end", () => {
      signal.removeEventListener("abort", abort);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    response.on("error", (error) => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

function requestPinned(url: URL, pinned: { address: string; family: number }, options: DiscoveryHttpRequest, signal: AbortSignal): Promise<{ status: number; headers: Headers; body: string }> {
  const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const headers = { ...(options.headers || {}), host: url.host };
    const req = transport(url, {
      method: options.method || "GET",
      headers,
      lookup: (_hostname, _lookupOptions, callback) => callback(null, pinned.address, pinned.family),
      signal,
    }, (response) => {
      void readBoundedResponse(response, options.maxBytes ?? 262_144, signal).then(
        (body) => resolve({ status: response.statusCode || 0, headers: new Headers(response.headers as Record<string, string>), body }),
        reject,
      );
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

export async function requestPublicDiscoveryUrl(initialUrl: URL, options: DiscoveryHttpRequest = {}): Promise<DiscoveryHttpResponse> {
  let current = new URL(initialUrl.toString());
  const allowLoopback = options.allowLoopback === true && isLoopbackDiscoveryHost(current.hostname);
  let headers = { ...(options.headers || {}) };
  const maxRedirects = Math.max(0, Math.min(4, options.maxRedirects ?? 4));
  for (let redirect = 0; redirect <= maxRedirects; redirect++) {
    const pinned = await resolvePublicAddress(current, allowLoopback);
    const remote = await requestPinned(current, pinned, { ...options, headers }, AbortSignal.timeout(options.timeoutMs ?? 15_000));
    if ([301, 302, 303, 307, 308].includes(remote.status) && remote.headers.get("location")) {
      const next = new URL(remote.headers.get("location")!, current);
      if (discoveryHostname(next.hostname) !== discoveryHostname(current.hostname)) {
        for (const key of Object.keys(headers)) if (key.toLowerCase() === "authorization") delete headers[key];
      }
      current = next;
      continue;
    }
    return { ...remote, finalUrl: current };
  }
  throw new Error("Too many redirects.");
}
