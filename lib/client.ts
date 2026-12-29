/**
 * Prefix for browser-side calls. Next.js `basePath` only prefixes router
 * navigations, not raw fetch(), so a CMS mounted under a sub-path must add it
 * here for its own client code to reach the API. A root-mounted install (the
 * default) adds no prefix at all.
 */
const BASE_PATH: string = process.env.NEXT_PUBLIC_CMS_BASE_PATH ?? "";

let csrfToken: string | null = null;
let csrfPending: Promise<string> | null = null;

function withBase(path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    const prefix = BASE_PATH.replace(/\/+$/, "");
    return `${prefix}${path.startsWith('/') ? path : `/${path}`}`;
}

/** CSRF token is fetched once and cached for the page lifetime. */
async function ensureCsrfToken(): Promise<string> {
    if (csrfToken) return csrfToken;
    if (!csrfPending) {
        csrfPending = fetch(withBase("/api/csrf"))
            .then((res) => res.json())
            .then((body) => { csrfToken = String(body?.token || ""); return csrfToken; })
            .finally(() => { csrfPending = null; });
    }
    return csrfPending;
}

/** Prime the token so the first mutating call is not delayed by a round trip. */
export function primeCsrf(): void {
    void ensureCsrfToken().catch(() => undefined);
}

/**
 * CSRF-aware raw fetch for callers that need to inspect status and error bodies
 * (for example, 422 contract warnings) instead of receiving a collapsed Error.
 */
export async function apiFetch(path: string, opts?: RequestInit): Promise<Response> {
    const method = (opts?.method || "GET").toUpperCase();
    const headers: Record<string, string> = { ...(opts?.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...((opts?.headers as Record<string, string>) || {}) };
    if (method !== "GET" && method !== "HEAD" && !headers["x-csrf-token"]) {
        try { headers["x-csrf-token"] = await ensureCsrfToken(); } catch { /* never block a request on CSRF priming */ }
    }
    return fetch(withBase(path), { ...opts, headers });
}

export async function api<T = any>(path: string, opts?: RequestInit): Promise<T> {
    const method = (opts?.method || "GET").toUpperCase();
    const headers: Record<string, string> = { ...(opts?.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...((opts?.headers as Record<string, string>) || {}) };
    if (method !== "GET" && method !== "HEAD" && !headers["x-csrf-token"]) {
        try { headers["x-csrf-token"] = await ensureCsrfToken(); } catch { /* never block a request on CSRF priming */ }
    }
    const res = await fetch(withBase(path), { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error((data as any).message_key || (data as any).error || res.statusText);
    return data as T;
}

export async function uploadFile(file: File, options?: { visibility?: "public" | "private"; access_role?: string }): Promise<any> {
    const visibility = options?.visibility ?? "public";
    const accessRole = options?.access_role ?? "subscriber";
    const form = new FormData();
    form.append("file", file);
    form.append("visibility", visibility);
    form.append("access_role", accessRole);
    const res = await fetch(withBase("/api/content/media"), {
        method: "POST",
        body: form,
        headers: { "x-csrf-token": await ensureCsrfToken() },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error((data as any).error || "Upload failed");
    return data;
}