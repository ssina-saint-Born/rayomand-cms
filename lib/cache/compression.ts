/**
 * Response Compression Middleware
 * Supports gzip, brotli, and deflate compression.
 *
 * Compression is off by default in development (where the built-in
 * compression and the dev tooling can double-compress or break hot reload).
 * It only activates in production, behind a load balancer or when a client
 * explicitly asks for a compressed encoding.
 */

import { NextRequest, NextResponse } from "next/server";
import { gzip, brotliCompress, deflate, constants as zlibConstants } from "node:zlib";
import { promisify } from "node:util";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
const deflateAsync = promisify(deflate);

const THRESHOLD = 1024; // Only compress responses larger than 1KB
const LEVEL = 6;

/**
 * Pick the best encoding the client accepts. Prefers brotli, then gzip.
 */
export function getAcceptedEncoding(request: Request): string {
  const acceptEncoding = request.headers.get("accept-encoding") || "";
  if (/\bbr\b/.test(acceptEncoding)) return "br";
  if (/\bgzip\b/.test(acceptEncoding)) return "gzip";
  if (/\bdeflate\b/.test(acceptEncoding)) return "deflate";
  return "identity";
}

function isCompressible(contentType: string): boolean {
  if (contentType.includes("image/")) return false;
  if (contentType.includes("video/")) return false;
  if (contentType.includes("audio/")) return false;
  if (contentType.includes("font/")) return false;
  if (contentType.includes("application/zip")) return false;
  if (contentType.includes("application/octet-stream")) return false;
  return true;
}

async function compressBuffer(data: Buffer, encoding: string): Promise<Buffer> {
  if (encoding === "br") return brotliAsync(data, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: LEVEL } });
  if (encoding === "gzip") return gzipAsync(data, { level: LEVEL });
  if (encoding === "deflate") return deflateAsync(data, { level: LEVEL });
  return data;
}

/**
 * Wrap a route handler so its Response is compressed when the client accepts
 * an encoding and the payload is large enough. Anything already compressed,
 * binary, or below the size threshold is returned unchanged.
 */
export async function compressionMiddleware(
  request: Request,
  handler: (req: Request) => Promise<Response>,
  options: { threshold?: number; level?: number } = {}
): Promise<Response> {
  // Compression never runs in development.
  if (process.env.NODE_ENV !== "production") {
    return handler(request);
  }

  const response = await handler(request);

  const contentType = response.headers.get("content-type") || "";
  if (!isCompressible(contentType)) return response;
  if (response.headers.get("content-encoding")) return response;

  const encoding = getAcceptedEncoding(request);
  if (encoding === "identity") return response;

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < (options.threshold ?? THRESHOLD)) return response;

  const compressed = await compressBuffer(buffer, encoding);

  const headers = new Headers(response.headers);
  headers.set("content-encoding", encoding);
  headers.set("content-length", compressed.length.toString());
  headers.set("vary", "Accept-Encoding");

  return new Response(compressed, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
