import { cmsError } from "./errors.js";
import type { McpConfig } from "./config.js";

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export interface CmsResponse<T = unknown> {
    status: number;
    ok: boolean;
    data: T;
}

export interface UploadRequest {
    field: string;
    filename: string;
    contentType: string;
    base64: string;
    fields?: Record<string, string>;
}

export class CmsClient {
    private readonly settings: McpConfig;

    constructor(config: McpConfig) {
        this.settings = config;
    }

    get config(): McpConfig {
        return this.settings;
    }

    async call<T = any>(method: HttpMethod, path: string, init: { query?: Record<string, unknown>; body?: unknown } = {}): Promise<CmsResponse<T>> {
        const url = new URL(this.config.baseUrl + this.appendQuery(path, init.query));
        const headers: Record<string, string> = { authorization: `Bearer ${this.config.token}`, accept: "application/json" };
        let body: string | undefined;
        if (init.body !== undefined && method !== "GET") {
            headers["content-type"] = "application/json";
            body = JSON.stringify(init.body);
        }
        const response = await this.fetch(method, url, headers, body);
        return this.read<T>(response, method, url.pathname + url.search);
    }

    async upload<T = any>(path: string, request: UploadRequest): Promise<CmsResponse<T>> {
        const buffer = Buffer.from(request.base64, "base64");
        if (!buffer.length) throw cmsError(0, "The base64 payload decoded to zero bytes.");
        const form = new FormData();
        form.append(request.field, new Blob([buffer], { type: request.contentType }), request.filename);
        for (const [key, value] of Object.entries(request.fields || {})) form.append(key, value);
        const response = await this.fetch("POST", new URL(this.config.baseUrl + path), { authorization: `Bearer ${this.config.token}` }, form);
        return this.read<T>(response, "POST", path);
    }

    private async fetch(method: HttpMethod, url: URL, headers: Record<string, string>, body?: unknown): Promise<Response> {
        try {
            return await fetch(url, {
                method,
                headers,
                body: body as any,
                signal: AbortSignal.timeout(this.settings.timeoutMs),
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw cmsError(0, `Cannot reach ${url.origin}: ${message}`);
        }
    }

    private async read<T>(response: Response, method: HttpMethod, path: string): Promise<CmsResponse<T>> {
        const text = await response.text().catch(() => "");
        let data: any = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = { raw: text.slice(0, 500) };
        }
        if (!response.ok) {
            const message = String(data?.error || data?.message || data?.raw || `${method} ${path} failed`);
            throw cmsError(response.status, message, data);
        }
        return { status: response.status, ok: true, data: data as T };
    }

    private appendQuery(path: string, query?: Record<string, unknown>): string {
        if (!query) return path;
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(query)) {
            if (value === undefined || value === null || value === "") continue;
            params.set(key, String(value));
        }
        const serialized = params.toString();
        return serialized ? `${path}${path.includes("?") ? "&" : "?"}${serialized}` : path;
    }
}