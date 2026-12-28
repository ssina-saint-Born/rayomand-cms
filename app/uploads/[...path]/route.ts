import { createReadStream, promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Uploaded public media lands in public/uploads at runtime, but Next's
// production server only guarantees static delivery for files present at
// startup, so anything uploaded after `next start` 404s as a static file.
// This Route Handler serves those files straight from disk instead. The
// middleware matcher skips /uploads/, so this handler is the only layer.
const UPLOADS_ROOT = path.resolve(process.cwd(), "public", "uploads");

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".zip": "application/zip",
};

// Raster formats are safe for the browser to render; every other extension
// (including .svg, .html, scripts, archives, documents) downloads as an
// attachment under a sandboxed policy so untrusted uploads can never execute.
const INLINE_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
]);

interface UploadsContext {
  params: { path: string | string[] };
}

/**
 * Validate the catch-all path and resolve it strictly inside UPLOADS_ROOT.
 * Anything suspicious fails closed to null so a 404 is returned.
 */
function safeUploadPath(rawPath: string | string[] | null | undefined): string | null {
  const segments = typeof rawPath === "string" ? rawPath.split("/") : rawPath;
  if (!Array.isArray(segments) || segments.length === 0) return null;
  for (const segment of segments) {
    if (
      !segment || // empty segments ("a//b")
      segment === "." ||
      segment === ".." || // traversal
      segment.includes("\0") || // null bytes
      segment.includes("\\") || // windows separators
      segment.includes("/") || // nested separators
      segment.startsWith(".") // dotfiles
    ) {
      return null;
    }
  }
  const resolved = path.resolve(UPLOADS_ROOT, ...segments);
  const relative = path.relative(UPLOADS_ROOT, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return resolved;
}

/** Shared GET/HEAD logic: identical headers either way, body only for GET. */
async function buildUploadResponse(
  req: NextRequest,
  rawPath: string | string[] | null | undefined,
  headOnly: boolean,
): Promise<Response> {
  const filePath = safeUploadPath(rawPath);
  if (!filePath) return new Response(null, { status: 404 });

  let stat: Stats;
  try {
    stat = await fs.stat(filePath);
  } catch {
    // ENOENT and friends all surface as not found; never leak fs internals.
    return new Response(null, { status: 404 });
  }
  // Directories, sockets and other non-regular files are never servable.
  if (!stat.isFile()) return new Response(null, { status: 404 });

  const headers = new Headers();
  const ext = path.extname(filePath).toLowerCase();
  headers.set("Content-Type", CONTENT_TYPES[ext] ?? "application/octet-stream");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Length", String(stat.size));
  // optimizeMedia() can rewrite the same stored_name in place after the
  // browser first saw it, so caches must never serve stale pre-optimization
  // bytes.
  headers.set("Last-Modified", stat.mtime.toUTCString());
  headers.set("Cache-Control", "public, max-age=0, must-revalidate");
  if (INLINE_EXTENSIONS.has(ext)) {
    headers.set("Content-Disposition", "inline");
  } else {
    headers.set("Content-Disposition", "attachment");
    headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  }

  if (headOnly) return new Response(null, { status: 200, headers });

  const ims = req.headers.get("if-modified-since");
  if (ims) {
    const imsMs = Date.parse(ims);
    if (!Number.isNaN(imsMs) && imsMs >= stat.mtime.getTime()) {
      return new Response(null, { status: 304, headers });
    }
  }
  // Type-only mismatch: Node's stream/web ReadableStream vs DOM BodyInit ReadableStream.
  const stream = Readable.toWeb(createReadStream(filePath)) as unknown as BodyInit;
  return new Response(stream, { status: 200, headers });
}

export async function GET(req: NextRequest, context: UploadsContext): Promise<Response> {
  return buildUploadResponse(req, context?.params?.path, false);
}

export async function HEAD(req: NextRequest, context: UploadsContext): Promise<Response> {
  return buildUploadResponse(req, context?.params?.path, true);
}
