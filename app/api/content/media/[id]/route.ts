import { getMedia, updateMedia, deleteMedia, removeStoredMedia, canManageMedia, canViewMedia, invalidateMediaCache } from "@/lib/media";
import { ok, fail, readBody, auth } from "@/lib/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function validId(value: string): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
    const { user, res } = await auth("author");
    if (res) return res;
    const id = validId(params.id);
    if (!id) return fail("Invalid id.");
    const media = await getMedia(id);
    if (!media) return fail("Not found", 404);
    if (!canViewMedia(user!, media)) return fail("Forbidden", 403);
    return ok(media);
}
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
    const { user, res } = await auth("author");
    if (res) return res;
    const id = validId(params.id);
    if (!id) return fail("Invalid id.");
    const media = await getMedia(id);
    if (!media) return fail("Not found", 404);
    if (!canManageMedia(user!, media) || !canViewMedia(user!, media)) return fail("Forbidden", 403);
    const body = await readBody(req);
    await updateMedia(id, {
        alt: body.alt !== undefined ? String(body.alt) : undefined,
        caption: body.caption !== undefined ? String(body.caption) : undefined,
        title: body.title !== undefined ? String(body.title) : undefined,
    });
    await invalidateMediaCache();
    return ok(await getMedia(id));
}
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
    const { user, res } = await auth("author");
    if (res) return res;
    const id = validId(params.id);
    if (!id) return fail("Invalid id.");
    const media = await getMedia(id);
    if (!media) return fail("Not found", 404);
    if (!canManageMedia(user!, media) || !canViewMedia(user!, media)) return fail("Forbidden", 403);
    const unusedFile = await deleteMedia(id);
    if (unusedFile) removeStoredMedia(unusedFile);
    await invalidateMediaCache();
    return ok({ deleted: true, id, file_deleted: !!unusedFile });
}
