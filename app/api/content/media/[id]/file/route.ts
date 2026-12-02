import fs from "node:fs/promises";
import { getMedia, mediaFilePath, canViewMedia } from "@/lib/media";
import { currentUser } from "@/lib/auth";
import { fail } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return fail("Invalid id.");
  const media = await getMedia(id);
  if (!media) return fail("Not found", 404);
  const user = await currentUser();
  if (!canViewMedia(user, media)) return fail("Forbidden", 403);
  if (media.visibility !== "private") {
    return new Response(null, { status: 307, headers: { Location: media.url || `/uploads/${media.stored_name}` } });
  }
  try {
    const data = await fs.readFile(mediaFilePath(media));
    const encodedName = encodeURIComponent(media.filename).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    const fallbackName = media.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": media.mime,
        "Content-Length": String(data.length),
        "Content-Disposition": `inline; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return fail("File not found.", 404);
  }
}
