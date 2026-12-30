/**
 * Prefix for browser-side calls. Next.js `basePath` only prefixes router
 * navigations, not raw fetch(), so a CMS mounted under a sub-path must add it
 * here for its own client code to reach the API. A root-mounted install (the
 * default) adds no prefix at all.
 */
const BASE_PATH: string = process.env.NEXT_PUBLIC_CMS_BASE_PATH ?? "";

let csrfToken: string | null = null;
let csrfPending: Promise<string> | null = null;
let csrfRefreshPending: Promise<string> | null = null;
let csrfGen = 0;

const CSRF_RETRY_MESSAGES = new Set([
    "Missing CSRF token.",
    "CSRF token mismatch.",
    "CSRF token expired.",
    "Invalid CSRF token signature.",
    "Malformed CSRF token.",
]);

function withBase(path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    const prefix = BASE_PATH.replace(/\/+$/, "");
    return `${prefix}${path.startsWith('/') ? path : `/${path}`}`;
}

async function fetchFreshCsrfToken(gen: number): Promise<string> {
    const res = await fetch(withBase("/api/csrf"), {
        credentials: "same-origin",
        cache: "no-store",
    });
    if (!res.ok) throw new Error(`CSRF token request failed (${res.status}).`);
    let body: any;
    try {
        body = await res.json();
    } catch {
        throw new Error("Invalid CSRF token response.");
    }
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!token) throw new Error("Invalid CSRF token response.");
    if (gen === csrfGen) csrfToken = token;
    return token;
}

async function refreshCsrfToken(failedToken: string | null): Promise<string> {
    if (failedToken !== null && csrfToken && csrfToken !== failedToken) return csrfToken;
    if (csrfRefreshPending) return csrfRefreshPending;
    const gen = ++csrfGen;
    csrfToken = null;
    csrfPending = null;
    let pending: Promise<string>;
    pending = fetchFreshCsrfToken(gen).finally(() => {
        if (csrfRefreshPending === pending) csrfRefreshPending = null;
    });
    csrfRefreshPending = pending;
    return pending;
}

/** CSRF token is fetched once and cached for the page lifetime. */
async function ensureCsrfToken(forceRefresh = false): Promise<string> {
    if (forceRefresh) return refreshCsrfToken(null);
    if (csrfToken) return csrfToken;
    if (csrfRefreshPending) return csrfRefreshPending;
    if (!csrfPending) {
        let pending: Promise<string>;
        pending = fetchFreshCsrfToken(csrfGen).finally(() => {
            if (csrfPending === pending) csrfPending = null;
        });
        csrfPending = pending;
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
    const headers = new Headers(opts?.headers);
    const credentials = opts?.credentials ?? "same-origin";
    const isMutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    const autoCsrf = isMutating && !headers.has("x-csrf-token");
    let tokenSent: string | null = null;
    if (autoCsrf) {
        try {
            const token = await ensureCsrfToken();
            if (token) {
                headers.set("x-csrf-token", token);
                tokenSent = token;
            }
        } catch { /* never block a request on CSRF priming */ }
    }
    const res = await fetch(withBase(path), { ...opts, headers, credentials });
    const replayable = !(typeof ReadableStream !== "undefined" && opts?.body instanceof ReadableStream);
    if (res.status === 403 && autoCsrf && replayable) {
        const body = await res.clone().json().catch(() => null);
        const messageKey = body && typeof body === "object" ? (body as any).message_key : undefined;
        if (typeof messageKey === "string" && CSRF_RETRY_MESSAGES.has(messageKey)) {
            let freshToken: string;
            try {
                freshToken = await refreshCsrfToken(tokenSent);
            } catch {
                return res;
            }
            const retryHeaders = new Headers(headers);
            retryHeaders.set("x-csrf-token", freshToken);
            return fetch(withBase(path), { ...opts, headers: retryHeaders, credentials });
        }
    }
    return res;
}

export async function api<T = any>(path: string, opts?: RequestInit): Promise<T> {
    const headers = new Headers(opts?.headers);
    if (!(opts?.body instanceof FormData) && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
    }
    const res = await apiFetch(path, { ...opts, headers });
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
    const res = await apiFetch("/api/content/media", { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error((data as any).error || "Upload failed");
    return data;
}
