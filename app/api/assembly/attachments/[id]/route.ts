import fs from "node:fs/promises";
import { fail } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { canAccessPost } from "@/lib/assembly/access";
import { getDb } from "@/lib/db";
import { getMedia, mediaFilePath } from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const mediaId = Math.trunc(Number(params.id));
  if (!Number.isInteger(mediaId) || mediaId <= 0) return fail("Invalid attachment", 400);
  const { viewer, user } = await assemblyViewer();
  const media = await getMedia(mediaId);
  if (!media || media.visibility !== "private") return fail("Not found", 404);
  const attachment = await getDb().one(
    "SELECT post_id FROM ry_assembly_post_attachments WHERE media_id=$1", mediaId,
  );
  if (attachment) {
    const post = await getDb().one("SELECT * FROM ry_assembly_posts WHERE id=$1", Number(attachment.post_id));
    if (!(await canAccessPost(viewer, post))) return fail("Forbidden", 403);
  } else {
    const upload = await getDb().one("SELECT user_id FROM ry_assembly_uploads WHERE media_id=$1", mediaId);
    if (!user || Number(upload?.user_id) !== user.id) return fail("Forbidden", 403);
  }
  try {
    const data = await fs.readFile(mediaFilePath(media));
    const inline = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(media.mime);
    const encodedName = encodeURIComponent(media.filename).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    const fallbackName = media.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": media.mime,
        "Content-Length": String(data.length),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch {
    return fail("File not found", 404);
  }
}
