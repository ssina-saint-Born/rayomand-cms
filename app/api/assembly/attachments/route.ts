import { fail, ok } from "@/lib/api";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { canAccessPost, canAccessTopic } from "@/lib/assembly/access";
import { forumCan } from "@/lib/assembly/permissions";
import { getForum } from "@/lib/assembly/forums";
import { getTopic } from "@/lib/assembly/topics";
import { getDb } from "@/lib/db";
import { getMedia, deleteMedia } from "@/lib/media";
import { saveUploadedMedia } from "@/lib/media-upload";
import { getAssemblySettings } from "@/lib/assembly/settings";
import { cleanupOrphanUploads, registerUpload } from "@/lib/assembly/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(req: Request) {
  const { user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  const id = Math.trunc(Number(new URL(req.url).searchParams.get("id")) || 0);
  const upload = await getDb().one(
    `SELECT u.media_id FROM ry_assembly_uploads u
     LEFT JOIN ry_assembly_post_attachments a ON a.media_id=u.media_id
     WHERE u.media_id=$1 AND u.user_id=$2 AND a.id IS NULL`, id, user.id,
  );
  if (!upload) return fail("Attachment not found", 404);
  await deleteMedia(id);
  return ok({ deleted: true });
}

export async function POST(req: Request) {
  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  const settings = await getAssemblySettings();
  if (!settings.enabled) return fail("The assembly is currently unavailable.", 503);
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return fail("No file uploaded", 400);
  const forumId = Math.trunc(Number(form.get("forumId")) || 0);
  const topicId = Math.trunc(Number(form.get("topicId")) || 0);
  const forum = await getForum(forumId);
  if (!forum || forum.status !== "active" || !(await forumCan(viewer, forum, "attach"))) return fail("Forbidden", 403);
  if (topicId) {
    const topic = await getTopic(topicId);
    if (!topic || topic.forum_id !== forum.id || !(await canAccessTopic(viewer, topic))) return fail("Forbidden", 403);
    const can = topic.user_id === user.id ? "create_own_reply" : "create_reply";
    if (!(await forumCan(viewer, forum, can))) return fail("Forbidden", 403);
  } else if (!(await forumCan(viewer, forum, "create_topic"))) {
    return fail("Forbidden", 403);
  }
  const pending = await getDb().one(
    `SELECT COUNT(*)::int AS count FROM ry_assembly_uploads u
     LEFT JOIN ry_assembly_post_attachments a ON a.media_id=u.media_id
     WHERE u.user_id=$1 AND a.id IS NULL`, user.id,
  );
  if (Number(pending?.count || 0) >= 20) return fail("Too many unattached uploads. Submit or remove existing files first.", 429);
  await cleanupOrphanUploads();
  const media = await saveUploadedMedia(file, {
    uploadedBy: user.id,
    visibility: "private",
    maxBytes: settings.attachmentMaxMb * 1024 * 1024,
  });
  await registerUpload(media.id, user.id, forum.id);
  return ok({
    id: media.id, media_id: media.id, filename: media.filename, mime: media.mime,
    size: media.size, url: `/api/assembly/attachments/${media.id}`,
  }, 201);
}
