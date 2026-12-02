import { listPosts, getPost, createPost, updatePost, trashPost, deletePost, restorePost, } from "./posts";
import { currentUser, canEdit, canPublish, canManage } from "./auth";
import { ok, fail, readBody, auth, num } from "./api";
import { getPostMeta, setMetaBatch } from "./postmeta";
import { ensureDefaultLanguage, getLanguages } from "./languages";
import { saveWorkingRevision, moderationView } from "./modeling/moderation";
import { getContentType } from "./modeling/contentTypes";
import { getWorkflow, DcWorkflow } from "./modeling/workflows";
import { setEntityBundle } from "./modeling/entityBundles";
import { resolveBundleEntityType } from "./modeling/entityTypes";
import { canAccessEntity, canViewEntity, getEntityAccessContext } from "./modeling/access";
import { invalidateEntityCache, invalidateEntityTypeCache } from "./cache";
import { attachIndexNowPublishResult } from "./discovery/http";
import { getDb, withTransaction } from "./db";
import { clearContentPassword, isContentProtected, setContentPassword } from "./post-password";
import type { PostType } from "./types";
import { validateStructuredBlocks } from "./structured-blocks";
import { getProfile, listKeyphrases, replaceKeyphrases, upsertProfile } from "./discovery/store";
import { validateProfilePatch } from "./discovery/service";

// Per-post SEO/social overrides persisted in `postmeta`.
const SEO_META_KEYS = ["seo_title", "seo_description", "seo_canonical", "seo_image", "seo_noindex"];

function pickSeoMeta(body: Record<string, any>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of SEO_META_KEYS) {
        if (body[k] !== undefined) out[k] = String(body[k] ?? "");
    }
    return out;
}

function profilePatchFromSeo(meta: Record<string, string>): Record<string, string> {
    const patch: Record<string, string> = {};
    if (meta.seo_title !== undefined) patch.seo_title = meta.seo_title;
    if (meta.seo_description !== undefined) patch.meta_description = meta.seo_description;
    if (meta.seo_canonical !== undefined) patch.canonical_url = meta.seo_canonical;
    if (meta.seo_image !== undefined) patch.social_image = meta.seo_image;
    if (meta.seo_noindex !== undefined) patch.robots_index = meta.seo_noindex === "1" ? "noindex" : "inherit";
    return patch;
}

function protectionPatch(body: Record<string, any>): string | null | undefined {
  if (body.protection_password === undefined) return undefined;
  const value = String(body.protection_password ?? "").trim();
  if (!value) return null;
  if (value.length > 256) throw new Error("The content password is too long.");
  return value;
}

async function saveProtectionPayload(id: number, password: string | null | undefined): Promise<void> {
  if (password === undefined) return;
  if (password === null) await clearContentPassword(id);
  else await setContentPassword(id, password);
}

function structuredContentError(content: unknown): string | null {
    return validateStructuredBlocks(content)[0] || null;
}

async function invalidatePostResponse(response: Response): Promise<Response> {
    if (!response.ok) return response;
    const data = await response.clone().json() as { id?: number; slug?: string };
    if (!data.id) return response;
    const locales = await getLanguages(false);
    for (const language of locales) {
        await invalidateEntityCache(language.slug, "posts", data.id);
        await invalidateEntityTypeCache(language.slug, "posts");
    }
    if (data.slug) {
        const { revalidatePath } = await import("next/cache");
        revalidatePath("/");
        revalidatePath(`/read/${data.slug}`);
    }
    return response;
}

export async function hardDeletePost(id: number): Promise<void> {
    await withTransaction(async () => {
        const db = getDb();
        // Bundle rows are children of the post and must be removed in the same
        // transaction, before deletePost removes the parent entity.
        await db.execute("DELETE FROM model_field_values WHERE entity_table='posts' AND entity_id=$1", id);
        await db.execute("DELETE FROM model_entity_bundles WHERE entity_table='posts' AND entity_id=$1", id);
        await deletePost(id);
    });
}

async function workingSnapshot(body: Record<string, any>, current: any): Promise<Record<string, any>> {
    const currentProfile = current.discovery?.profile ?? await getProfile(current.type, current.id);
    const currentKeyphrases = current.discovery?.keyphrases ?? await listKeyphrases(current.type, current.id);
    const seo = { ...(current.seo || {}), ...pickSeoMeta(body) };
    const legacyPatch = profilePatchFromSeo(pickSeoMeta(body));
    const profile = body.discovery?.profile ?? (Object.keys(legacyPatch).length
        ? { ...(currentProfile || {}), ...legacyPatch }
        : currentProfile);
    return {
        title: body.title !== undefined ? body.title : current.title,
        content: body.content !== undefined ? body.content : current.content,
        excerpt: body.excerpt !== undefined ? body.excerpt : current.excerpt,
        slug: body.slug !== undefined ? body.slug : current.slug,
        parent_id: body.parent_id !== undefined ? body.parent_id : current.parent_id,
        featured_media_id: body.featured_media_id !== undefined ? body.featured_media_id : current.featured_media_id,
        comment_status: body.comment_status !== undefined ? body.comment_status : current.comment_status,
        sticky: body.sticky !== undefined ? body.sticky : current.sticky,
        format: body.format !== undefined ? body.format : current.format,
        menu_order: body.menu_order !== undefined ? body.menu_order : current.menu_order,
        category_ids: body.category_ids !== undefined ? body.category_ids : current.categories?.map((c: any) => c.id) || [],
        tag_ids: body.tag_ids !== undefined ? body.tag_ids : current.tags?.map((t: any) => t.id) || [],
        scheduled_at: body.scheduled_at !== undefined ? body.scheduled_at : current.scheduled_at || null,
        lang: body.lang !== undefined ? body.lang : current.lang,
        post_type: current.type,
        seo,
        discovery: body.discovery ?? { profile, keyphrases: currentKeyphrases },
    };
}

async function saveDiscoveryPayload(postType: PostType, id: number, payload: unknown, legacyMeta: Record<string, string> = {}): Promise<void> {
    const data = payload && typeof payload === "object" && !Array.isArray(payload)
        ? payload as Record<string, any>
        : {};
    const legacyPatch = profilePatchFromSeo(legacyMeta);
    let profile = data.profile;
    if (profile === undefined && Object.keys(legacyPatch).length) {
        profile = { ...((await getProfile(postType, id)) || {}), ...legacyPatch };
    }
    if (profile !== undefined) await upsertProfile(postType, id, validateProfilePatch(profile));
    if (data.keyphrases !== undefined) await replaceKeyphrases(postType, id, data.keyphrases);
}

export async function handleList(req: Request, type: PostType): Promise<Response> {
    const url = new URL(req.url);
    const u = (await currentUser());
    const status = canEdit(u)
        ? (url.searchParams.get("status") as any) || "any"
        : "publish";
    const page = Math.max(1, num(url.searchParams.get("page")) || 1);
    const perPage = Math.min(100, Math.max(1, num(url.searchParams.get("per_page")) || 10));
    const result = await listPosts({
        type,
        status,
        search: url.searchParams.get("search") || undefined,
        category: num(url.searchParams.get("category")),
        tag: num(url.searchParams.get("tag")),
        author: canManage(u) ? num(url.searchParams.get("author")) : u?.id,
        lang: url.searchParams.get("lang") || undefined,
        viewer: u ?? null,
        page,
        perPage,
    });
    return ok({
        items: result.items,
        total: result.total,
        page,
        perPage,
        totalPages: Math.max(1, Math.ceil(result.total / perPage)),
    });
}
export async function handleCreate(req: Request, type: PostType): Promise<Response> {
    const { user, res } = (await auth("contributor"));
    if (res)
        return res;
    const body = await readBody(req);
    if (body.content !== undefined) {
        const error = structuredContentError(body.content);
        if (error) return fail(error, 400);
    }
    let passwordPatch: string | null | undefined;
    try { passwordPatch = protectionPatch(body); }
    catch (error) { return fail(error instanceof Error ? error.message : "Invalid content password.", 400); }
    let status = body.status || "draft";
    if ((status === "publish" || status === "private" || status === "future") && !canPublish(user!))
        status = "pending";
    const authorId = body.author_id && canManage(user!) ? Number(body.author_id) : user!.id;
    if (!body.lang) {
        const def = await ensureDefaultLanguage();
        if (def) body.lang = def.slug;
    }
    let contentTypeId: number | null = null;
    if (body.content_type_id !== undefined && body.content_type_id !== null && body.content_type_id !== "") {
        contentTypeId = Number(body.content_type_id);
        if (!Number.isSafeInteger(contentTypeId) || contentTypeId <= 0)
            return fail("Invalid content type.", 400);
    }
    const response = await withTransaction(async () => {
        const db = getDb();
        let workflow: DcWorkflow | null = null;
        if (contentTypeId != null) {
            if (!(await db.one("SELECT id FROM model_content_types WHERE id=$1 FOR UPDATE", contentTypeId)))
                return fail("Content type not found.", 404);
            const ct = await getContentType(contentTypeId);
            if (!ct) return fail("Content type not found.", 404);
            if (resolveBundleEntityType(ct).id !== type) return fail("Content type does not match this entity.", 400);
            if (!canAccessEntity(user!, "create", { access: ct.access, ownerUserId: user!.id, exists: true }))
                return fail("Forbidden", 403);
            if (ct.workflow_id != null) {
                if (!(await db.one("SELECT id FROM model_workflows WHERE id=$1 FOR UPDATE", ct.workflow_id)))
                    return fail("Workflow not found.", 404);
                workflow = await getWorkflow(ct.workflow_id);
                if (!workflow) return fail("Workflow not found.", 404);
            }
        }
        const id = await createPost({ ...body, type, status: workflow ? "draft" : status }, authorId);
        if (contentTypeId != null) await setEntityBundle("posts", id, contentTypeId);
        await saveProtectionPayload(id, passwordPatch);
        const current = await withMeta(await getPost(id));
        if (workflow) {
            const snapshot = await workingSnapshot(body, current);
            const revisionId = await saveWorkingRevision("posts", id, {
                title: String(snapshot.title || ""),
                content: snapshot.content,
                excerpt: String(snapshot.excerpt || ""),
                moderationState: workflow.initial_state,
                authorId: authorId,
                snapshot,
            });
            return ok({ ...current, moderation: { workflow_id: workflow.id, state: workflow.initial_state, working_revision_id: revisionId } }, 201);
        }
        const meta = pickSeoMeta(body);
        if (Object.keys(meta).length)
            await setMetaBatch(id, meta);
        await saveDiscoveryPayload(type, id, body.discovery, meta);
        await saveProtectionPayload(id, passwordPatch);
        return ok(await withMeta(await getPost(id)), 201);
    });
    return invalidatePostResponse(await attachIndexNowPublishResult(response, type, undefined, null));
}
export async function handleGet(id: number): Promise<Response> {
    if (!Number.isSafeInteger(id) || id <= 0) return fail("Not found", 404);
    const post = (await getPost(id));
    if (!post)
        return fail("Not found", 404);
    const u = (await currentUser());
    if (post.status !== "publish" && !canEdit(u))
        return fail("Not found", 404);
    const context = await getEntityAccessContext("posts", id);
    if (!context.row || !canViewEntity(u, context))
        return fail("Not found", 404);
    return ok(await withMeta(post));
}
export async function handlePatch(id: number, req: Request): Promise<Response> {
    if (!Number.isSafeInteger(id) || id <= 0) return fail("Not found", 404);
    const { user, res } = (await auth("contributor"));
    if (res)
        return res;
    const body = await readBody(req);
    if (body.content !== undefined) {
        const error = structuredContentError(body.content);
        if (error) return fail(error, 400);
    }
    let passwordPatch: string | null | undefined;
    try { passwordPatch = protectionPatch(body); }
    catch (error) { return fail(error instanceof Error ? error.message : "Invalid content password.", 400); }
    let previousStatus: string | null = null;
    let entityKind: PostType = "post";
    const response = await withTransaction(async () => {
        const db = getDb();
        if (!(await db.one("SELECT id FROM posts WHERE id=$1 FOR UPDATE", id)))
            return fail("Not found", 404);
        let context = await getEntityAccessContext("posts", id);
        if (context.contentTypeId != null) {
            if (!(await db.one("SELECT id FROM model_content_types WHERE id=$1 FOR UPDATE", context.contentTypeId)))
                return fail("Forbidden", 403);
            context = await getEntityAccessContext("posts", id);
        }
        const post = await getPost(id);
        if (!post || !context.row) return fail("Not found", 404);
        previousStatus = post.status;
        entityKind = post.type;
        if (context.bundleMismatch || (context.contentType
            ? !canAccessEntity(user!, "edit", { access: context.contentType.access, ownerUserId: context.ownerUserId, exists: true })
            : !canManage(user!) && post.author_id !== user!.id))
            return fail("Forbidden", 403);
        await saveProtectionPayload(id, passwordPatch);
        let workflow: DcWorkflow | null = null;
        if (context.contentType?.workflow_id != null) {
            const workflowId = Number(context.contentType.workflow_id);
            if (!(await db.one("SELECT id FROM model_workflows WHERE id=$1 FOR UPDATE", workflowId)))
                return fail("Workflow not found.", 404);
            workflow = await getWorkflow(workflowId);
            if (!workflow) return fail("Workflow not found.", 404);
        }
        if (workflow) {
            const view = await moderationView("posts", id, context.contentTypeId, user!);
            if (!view) return fail("Forbidden", 403);
            const current = await withMeta(post);
            const snapshot = await workingSnapshot(body, current);
            const revisionId = await saveWorkingRevision("posts", id, {
                title: String(snapshot.title || ""),
                content: snapshot.content,
                excerpt: String(snapshot.excerpt || ""),
                moderationState: view.currentState,
                authorId: user!.id,
                snapshot,
            });
            return ok({ ...current, moderation: { workflow_id: workflow.id, state: view.currentState, working_revision_id: revisionId } });
        }
        if ((body.status === "publish" || body.status === "private" || body.status === "future") &&
            !canPublish(user!))
            body.status = "pending";
        await updatePost(id, body);
        const meta = pickSeoMeta(body);
        if (Object.keys(meta).length)
            await setMetaBatch(id, meta);
        await saveDiscoveryPayload(post.type, id, body.discovery, meta);
        await saveProtectionPayload(id, passwordPatch);
        return ok(await withMeta(await getPost(id)));
    });
    return invalidatePostResponse(await attachIndexNowPublishResult(response, entityKind, id, previousStatus));
}
export async function handleDelete(id: number, req: Request): Promise<Response> {
    if (!Number.isSafeInteger(id) || id <= 0) return fail("Not found", 404);
    const { user, res } = (await auth("contributor"));
    if (res)
        return res;
    const url = new URL(req.url);
    const action = url.searchParams.get("action");
    const response = await withTransaction(async () => {
        const db = getDb();
        if (!(await db.one("SELECT id FROM posts WHERE id=$1 FOR UPDATE", id)))
            return fail("Not found", 404);
        let context = await getEntityAccessContext("posts", id);
        if (context.contentTypeId != null) {
            if (!(await db.one("SELECT id FROM model_content_types WHERE id=$1 FOR UPDATE", context.contentTypeId)))
                return fail("Forbidden", 403);
            context = await getEntityAccessContext("posts", id);
        }
        const post = await getPost(id);
        if (!post || !context.row) return fail("Not found", 404);
        if (action === "restore") {
            if (context.bundleMismatch || (context.contentType
                ? !canAccessEntity(user!, "edit", { access: context.contentType.access, ownerUserId: context.ownerUserId, exists: true })
                : !canManage(user!) && post.author_id !== user!.id))
                return fail("Forbidden", 403);
            await restorePost(id);
            return ok(await getPost(id));
        }
        if (context.bundleMismatch || !canAccessEntity(user!, "delete", { access: context.contentType?.access, ownerUserId: context.ownerUserId, exists: true }))
            return fail("Forbidden", 403);
        const force = url.searchParams.get("force") === "1";
        if (force) {
            await hardDeletePost(id);
            return ok({ deleted: true, id });
        }
        await trashPost(id);
        return ok(await getPost(id));
    });
    return invalidatePostResponse(response);
}

// Attach SEO meta to a post payload so the editor can hydrate its panel.
async function withMeta(post: any): Promise<any> {
    if (!post) return post;
    const meta = await getPostMeta(post.id);
    const bundle = await getDb().one("SELECT content_type_id FROM model_entity_bundles WHERE entity_table='posts' AND entity_id=$1", post.id);
    const seo: Record<string, string> = {};
    for (const k of SEO_META_KEYS) seo[k] = meta[k] || "";
    const [profile, keyphrases, passwordProtected] = await Promise.all([getProfile(post.type, post.id), listKeyphrases(post.type, post.id), isContentProtected(post.id)]);
    return { ...post, content_type_id: bundle ? Number(bundle.content_type_id) : null, seo, discovery: { profile, keyphrases }, password_protected: passwordProtected };
}
