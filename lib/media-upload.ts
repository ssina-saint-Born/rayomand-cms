import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createMedia, getMedia, invalidateMediaCache, mediaDirectory, removeStoredMedia } from "./media";
import { now } from "./db";
import type { Media, Role } from "./types";

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "audio/mpeg": "mp3",
  "video/mp4": "mp4",
  "application/zip": "zip",
};

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

function matchesSignature(mime: string, data: Buffer): boolean {
  if (mime === "image/png") return data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === "image/jpeg") return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (mime === "image/gif") return ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString("ascii"));
  if (mime === "image/webp") return data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP";
  if (mime === "application/pdf") return data.subarray(0, 5).toString("ascii") === "%PDF-";
  if (mime === "text/plain") return !data.includes(0);
  if (mime === "audio/mpeg") return data.subarray(0, 3).toString("ascii") === "ID3" || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0);
  if (mime === "video/mp4") return data.subarray(4, 8).toString("ascii") === "ftyp";
  if (mime === "application/zip") return data[0] === 0x50 && data[1] === 0x4b && (data[2] === 3 || data[2] === 5 || data[2] === 7);
  return false;
}

export async function saveUploadedMedia(file: File, options: {
  uploadedBy: number;
  visibility?: "public" | "private";
  accessRole?: Role;
  maxBytes?: number;
}): Promise<Media> {
  const ext = EXTENSIONS[file.type];
  if (!ext) throw new Error(`Unsupported file type: ${file.type || "unknown"}`);
  const maxBytes = Math.min(MAX_UPLOAD_BYTES, Math.max(1, options.maxBytes || MAX_UPLOAD_BYTES));
  if (!file.size) throw new Error("The uploaded file is empty.");
  if (file.size > maxBytes) throw new Error(`File exceeds ${Math.floor(maxBytes / 1024 / 1024)} MB limit.`);
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!matchesSignature(file.type, buffer)) throw new Error("File content does not match its declared type.");
  const visibility = options.visibility || "public";
  const storedName = `${randomBytes(20).toString("hex")}.${ext}`;
  const directory = mediaDirectory(visibility);
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, storedName);
  try {
    await fs.writeFile(target, buffer, { flag: "wx" });
    const id = await createMedia({
      filename: path.basename(file.name).slice(0, 255),
      stored_name: storedName,
      mime: file.type,
      size: file.size,
      title: path.basename(file.name).replace(/\.[^.]+$/, "").slice(0, 255),
      uploaded_by: options.uploadedBy,
      visibility,
      access_role: options.accessRole || "subscriber",
    });
    await invalidateMediaCache();
    if (visibility === "public" && file.type.startsWith("image/")) {
      try {
        const { getImageSettings, optimizeMedia } = await import("./image-optimizer");
        const settings = await getImageSettings();
        if (settings.auto) await optimizeMedia(id, { settings });
      } catch { /* optimization is advisory */ }
    }
    const media = await getMedia(id);
    if (!media) throw new Error("Media could not be saved.");
    return media;
  } catch (error) {
    await fs.rm(target, { force: true });
    throw error;
  }
}

export function mediaCreatedAt(media: Media): string {
  return String((media as any).created_at || now());
}
