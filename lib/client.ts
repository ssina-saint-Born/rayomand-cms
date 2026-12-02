export async function api<T = any>(path: string, opts?: RequestInit): Promise<T> {
    const res = await fetch(path, {
        ...opts,
        headers: { ...(opts?.body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...(opts?.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error((data as any).message_key || (data as any).error || res.statusText);
    return data as T;
}
export async function uploadFile(file: File, options: { visibility?: "public" | "private"; access_role?: string } = {}): Promise<any> {
    const form = new FormData();
    form.append("file", file);
    form.append("visibility", options.visibility || "public");
    form.append("access_role", options.access_role || "subscriber");
    const res = await fetch("/api/content/media", { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw new Error((data as any).message_key || (data as any).error || "Upload failed");
    return data;
}
