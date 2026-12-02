import { z } from "zod";
import type { ToolDefinition, ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, idField, queryField, searchField } from "./common.js";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function registerMediaTools(registry: ToolRegistry): void {
    registry.register({
        name: "media.overview", title: "Image optimization overview",
        description: "Media Care statistics: images, optimized count, space saved and generated WebP/AVIF copies.",
        scope: "media:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/media-care/overview" }),
    });

    registry.register({
        name: "media.library.list", title: "List media",
        description: "List the media library with optimization status and savings.",
        scope: "media:read",
        inputSchema: { q: searchField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/media-care/assets", query: { q: args.q, ...args.query } }),
        present: (data: any) => ({ items: Array.isArray(data) ? data : data?.items ?? [], total: Array.isArray(data) ? data.length : data?.total ?? 0 }),
    });

    registry.register({
        name: "media.scan", title: "Scan library",
        description: "Rescan the library to refresh optimization statistics.",
        scope: "media:write",
        inputSchema: { dry_run: dryRun },
        plan: () => ({ method: "POST", path: "/api/media-care/scan", body: {} }),
    });

    registry.register({
        name: "media.optimize", title: "Optimize images",
        description: "Optimize one image when media_id is given, otherwise optimize the whole library.",
        scope: "media:write",
        inputSchema: { media_id: idField.optional(), force: z.boolean().optional(), dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/media-care/optimize", body: { mediaId: args.media_id, force: args.force ?? false } }),
    });

    registry.register({
        name: "media.upload", title: "Upload media",
        description: "Upload a file to the media library. Send base64 payload of at most 10 MB.",
        scope: "media:write",
        inputSchema: {
            filename: z.string().min(1),
            content_type: z.string().min(1).describe("MIME type, for example image/png."),
            base64: z.string().min(1).describe("Base64 encoded file contents."),
            visibility: z.enum(["public", "private"]).optional(),
            access_role: z.string().optional(),
            title: z.string().optional(),
            dry_run: dryRun,
        },
        plan: (args) => ({ method: "POST", path: "/api/content/media" }),
        upload: (args) => ({
            path: "/api/content/media",
            field: "file",
            filename: args.filename,
            contentType: args.content_type,
            base64: args.base64,
            fields: { visibility: args.visibility ?? "public", access_role: args.access_role ?? "subscriber", title: args.title ?? "" },
        }),
        present: (data: any) => ({ id: data?.id ?? null, filename: data?.filename ?? null, mime: data?.mime ?? null, url: data?.url ?? null, size: data?.size ?? null }),
    });

    registry.register({
        name: "media.update", title: "Update media",
        description: "Update media metadata such as title, alt text or visibility.",
        scope: "media:write",
        inputSchema: { id: idField, fields: z.record(z.any()).optional(), dry_run: dryRun },
        plan: (args) => ({ method: "PATCH", path: `/api/content/media/${args.id}`, body: args.fields ?? {} }),
    });

    registry.register({
        name: "media.delete", title: "Delete media",
        description: "Permanently delete a media item. Requires confirm=true.",
        scope: "media:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/content/media/${args.id}` }),
    });

    registry.register({
        name: "media.optimize.settings", title: "Read optimization settings",
        description: "Read Media Care settings (quality levels, WebP/AVIF, lazy loading).",
        scope: "media:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/media-care/overview" }),
        present: (data: any) => data?.settings ?? null,
    });
}

export const MEDIA_UPLOAD_LIMIT = MAX_UPLOAD_BYTES;