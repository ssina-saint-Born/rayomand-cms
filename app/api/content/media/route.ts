import { ok, fail, auth } from "@/lib/api";
import { listMedia } from "@/lib/media";
import { saveUploadedMedia } from "@/lib/media-upload";
import { ROLE_RANK, type Role } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
    const { user, res } = await auth("author");
    if (res) return res;
    return ok(await listMedia(user!));
}
export async function POST(req: Request) {
    const { user, res } = (await auth("author"));
    if (res)
        return res;
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File))
        return fail("No file uploaded");
    const visibility = String(form.get("visibility") || "public");
    if (visibility !== "public" && visibility !== "private") return fail("Invalid media visibility.");
    const accessRole = String(form.get("access_role") || "subscriber") as Role;
    if (!ROLE_RANK[accessRole]) return fail("Invalid access role.");
    const media = await saveUploadedMedia(file, {
      uploadedBy: user!.id,
      visibility: visibility as "public" | "private",
      accessRole,
    });
    return ok(media, 201);
}
