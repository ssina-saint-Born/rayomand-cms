import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { FRONTEND_CONTENT_TYPES } from "@/lib/theme/frontend-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FRONTEND_ROOT = path.resolve(process.cwd(), "public", "frontends");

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
    const contentType = FRONTEND_CONTENT_TYPES[ext] || "application/octet-stream";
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
