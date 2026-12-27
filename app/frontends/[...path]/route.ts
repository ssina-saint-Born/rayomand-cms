import { readFile, stat } from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FRONTEND_ROOT = path.resolve(process.cwd(), "public", "frontends");

const CONTENT_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".map": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".wasm": "application/wasm",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
};

function notFound(): Response {
    return new Response("Not found", { status: 404, headers: { "X-Content-Type-Options": "nosniff" } });
}

function safeSegments(params: { path?: string[] }): string[] | null {
    const segments = params?.path;
    if (!Array.isArray(segments) || !segments.length)
        return null;
    for (const segment of segments) {
        if (typeof segment !== "string" || !segment)
            return null;
        if (segment === "." || segment === "..")
            return null;
        if (segment.includes("\0") || segment.includes("\\") || segment.includes("/"))
            return null;
        if (segment.startsWith("."))
            return null;
    }
    return segments;
}

function headersFor(filePath: string): Headers {
    const base = path.basename(filePath).toLowerCase();
    const ext = path.extname(filePath).toLowerCase();
    const contentType = CONTENT_TYPES[ext] || "application/octet-stream";
    const headers = new Headers({
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": ext === ".html" || ext === ".htm" || base === "config.js"
            ? "no-cache"
            : "public, max-age=3600",
    });
    return headers;
}

async function handle(req: Request, { params }: { params: { path: string[] } }, headOnly: boolean): Promise<Response> {
    const segments = safeSegments(params);
    if (!segments)
        return notFound();

    const target = path.resolve(FRONTEND_ROOT, ...segments);
    const rel = path.relative(FRONTEND_ROOT, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
        return notFound();
    if (rel.split(path.sep).some((part) => !part || part === "." || part === ".." || part.startsWith(".")))
        return notFound();

    let info;
    try {
        info = await stat(target);
    }
    catch {
        return notFound();
    }
    if (!info.isFile())
        return notFound();

    const headers = headersFor(target);
    headers.set("Content-Length", String(info.size));
    if (headOnly)
        return new Response(null, { status: 200, headers });

    try {
        const data = await readFile(target);
        return new Response(new Uint8Array(data), { status: 200, headers });
    }
    catch (error: any) {
        if (error?.code === "ENOENT" || error?.code === "EISDIR")
            return notFound();
        return notFound();
    }
}

export async function GET(req: Request, ctx: { params: { path: string[] } }) {
    return handle(req, ctx, false);
}

export async function HEAD(req: Request, ctx: { params: { path: string[] } }) {
    return handle(req, ctx, true);
}
