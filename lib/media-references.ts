import type { Media } from "./types";

export interface MediaReference {
  media_id?: number;
  url?: string;
  alt?: string;
  visibility?: "public" | "private";
}

export function isMediaId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** New selections retain both the stable row id and the URL known at selection time. */
export function mediaReferenceFrom(media: Media): MediaReference {
  return {
    media_id: media.id,
    url: media.url || "",
    alt: media.alt || "",
    visibility: media.visibility || "public",
  };
}

/**
 * Legacy URL-only image/gallery/cover blocks keep working. Private selections
 * always use the authorized delivery endpoint; public selections keep their
 * direct /uploads URL. ID-only references also resolve safely.
 */
export function resolveMediaUrl(reference: MediaReference | null | undefined): string {
  if (!reference) return "";
  const id = isMediaId(reference.media_id) ? reference.media_id : null;
  if (id && reference.visibility === "private") return `/api/content/media/${id}/file`;
  if (typeof reference.url === "string" && reference.url) return reference.url;
  return id ? `/api/content/media/${id}/file` : "";
}

export function validateMediaReference(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "Invalid media reference.";
  const ref = value as Record<string, unknown>;
  if (ref.media_id != null && !isMediaId(ref.media_id)) return "Invalid media reference.";
  if (ref.url !== undefined && typeof ref.url !== "string") return "Invalid media URL.";
  if (ref.alt !== undefined && typeof ref.alt !== "string") return "Invalid alt text.";
  if (ref.visibility !== undefined && ref.visibility !== "public" && ref.visibility !== "private") return "Invalid media visibility.";
  return null;
}
