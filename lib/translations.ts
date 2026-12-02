import { getDb, withTransaction } from "./db";
import { getPost, createPost, updatePost } from "./posts";
import { getPostMeta, setMetaBatch } from "./postmeta";
import { getDefaultLanguage, getLanguage, getPostTranslations, getTermTranslations } from "./languages";
import { getTerm, createTerm } from "./terms";
import type { PostInput } from "./posts";
import type { Post, PostStatus, User } from "./types";
import { canManage, canPublish, isAdmin } from "./auth";
import { canAuthorInLanguage } from "./language-access";
import { canAccessEntity, canViewEntity, getEntityAccessContext, parseAccessRules, type EntityAccessContext } from "./modeling/access";
import { getWorkflow, type DcWorkflow } from "./modeling/workflows";
import { moderationView, saveWorkingRevision } from "./modeling/moderation";
import { setEntityBundle } from "./modeling/entityBundles";

// Translation workflows for duplicating posts, bulk translation and
// translation-metadata synchronization.
//
// A translation is a separate row that shares `translation_id` with its
// siblings. Creating one can copy content (duplicate) and/or copy metadata
// (sync). Slugs are per-language, so a translation may keep the source slug.

export interface CreateTranslationOptions {
    // Start from a copy of the source's title/content instead of blank.
    copyContent?: boolean;
    // Copy SEO meta, excerpt, featured image, sticky and term assignments.
    copyMeta?: boolean;
    // Machine translation fills SEO itself instead of copying source values.
    copySeo?: boolean;
    // Publish immediately instead of leaving a draft.
    publish?: boolean;
    // Optional explicit slug; defaults to the source slug in the new language.
    slug?: string;
    title?: string;
}

// Post meta keys copied when synchronizing translations.
const SYNC_META_KEYS = [
    "seo_title", "seo_description", "seo_canonical", "seo_image", "seo_noindex",
];

export type TranslationAccess =
    | { ok: true; source: Post; target: Post | null; sourceContext: EntityAccessContext; targetContext: EntityAccessContext | null; workflow: DcWorkflow | null }
    | { ok: false; error: string; status: number };

export interface TranslationModerationResult {
    workflow_id: number;
    state: string;
    working_revision_id: number | null;
}

function canEditLegacyPost(user: User, post: Post): boolean {
    return canManage(user) || post.author_id === user.id;
}

function canEditTranslationTarget(user: User, target: Post, context: EntityAccessContext): boolean {
    if (!context.row || context.bundleMismatch) return false;
    if (context.contentType) {
        return canAccessEntity(user, "edit", {
            access: context.contentType.access,
            ownerUserId: context.ownerUserId,
            exists: true,
        });
    }
    return canEditLegacyPost(user, target);
}

function assertTranslationCreateAccess(user: User, context: EntityAccessContext): void {
    if (!context.row || context.bundleMismatch) throw new Error("Forbidden");
    if (context.contentType) {
        const rules = parseAccessRules(context.contentType.access);
        if (!rules.valid) throw new Error("Forbidden");
        if (rules.configured && !canAccessEntity(user, "create", {
            access: context.contentType.access,
            ownerUserId: user.id,
            exists: true,
        })) throw new Error("Forbidden");
    }
}

async function workflowForContext(context: EntityAccessContext): Promise<DcWorkflow | null> {
    if (context.contentType?.workflow_id == null) return null;
    const workflow = await getWorkflow(context.contentType.workflow_id);
    if (!workflow || !workflow.states.some((state) => state.state === workflow.initial_state))
        throw new Error("Workflow not found.");
    return workflow;
}

async function lockTranslationConfiguration(context: EntityAccessContext): Promise<EntityAccessContext> {
    if (context.contentTypeId == null) return context;
    const db = getDb();
    if (!(await db.one("SELECT id FROM model_content_types WHERE id=$1 FOR UPDATE", context.contentTypeId)))
        throw new Error("Forbidden");
    if (context.contentType?.workflow_id != null && !(await db.one("SELECT id FROM model_workflows WHERE id=$1 FOR UPDATE", context.contentType.workflow_id)))
        throw new Error("Workflow not found.");
    return getEntityAccessContext(context.entityTable, context.entityId);
}

function translationSnapshot(input: Record<string, any>, current: Post, seo: Record<string, string>): Record<string, unknown> {
    return {
        title: input.title !== undefined ? input.title : current.title,
        content: input.content !== undefined ? input.content : current.content,
        excerpt: input.excerpt !== undefined ? input.excerpt : current.excerpt,
        slug: input.slug !== undefined ? input.slug : current.slug,
        parent_id: input.parent_id !== undefined ? input.parent_id : current.parent_id,
        featured_media_id: input.featured_media_id !== undefined ? input.featured_media_id : current.featured_media_id,
        comment_status: input.comment_status !== undefined ? input.comment_status : current.comment_status,
        sticky: input.sticky !== undefined ? input.sticky : current.sticky,
        format: input.format !== undefined ? input.format : current.format,
        menu_order: input.menu_order !== undefined ? input.menu_order : current.menu_order,
        category_ids: input.category_ids !== undefined ? input.category_ids : current.categories?.map((category) => category.id) || [],
        tag_ids: input.tag_ids !== undefined ? input.tag_ids : current.tags?.map((tag) => tag.id) || [],
        scheduled_at: input.scheduled_at !== undefined ? input.scheduled_at : (current as any).scheduled_at || null,
        lang: input.lang !== undefined ? input.lang : current.lang,
        seo,
    };
}

export async function saveTranslationWorkingRevision(
    postId: number,
    user: User,
    moderationState: string,
    input: Record<string, any>,
    seo: Record<string, string> = {},
): Promise<number | null> {
    const current = await getPost(postId);
    if (!current) throw new Error("Target post not found.");
    const snapshot = translationSnapshot(input, current, seo);
    return saveWorkingRevision("posts", postId, {
        title: String(snapshot.title || ""),
        content: snapshot.content,
        excerpt: String(snapshot.excerpt || ""),
        moderationState,
        authorId: user.id,
        snapshot,
    });
}

/** Persist a translation edit live only when its target bundle is not moderated. */
export async function savePostTranslationUpdate(
    current: Post,
    user: User,
    input: Partial<PostInput>,
    seo: Record<string, string> = {},
): Promise<{ moderated: boolean; revisionId: number | null; state: string | null }> {
    return withTransaction(async () => {
        const db = getDb();
        if (!(await db.one("SELECT id FROM posts WHERE id=$1 FOR UPDATE", current.id)))
            throw new Error("Target post not found.");
        const latest = await getPost(current.id);
        if (!latest) throw new Error("Target post not found.");
        const initialContext = await getEntityAccessContext("posts", latest.id);
        const context = await lockTranslationConfiguration(initialContext);
        if (!canEditTranslationTarget(user, latest, context)) throw new Error("Forbidden");
        const workflow = await workflowForContext(context);
        if (!workflow) {
            if (input.status !== undefined && ["publish", "private", "future"].includes(String(input.status)) && !canPublish(user))
                throw new Error("Forbidden");
            await updatePost(latest.id, input);
            if (Object.keys(seo).length) await setMetaBatch(latest.id, seo);
            return { moderated: false, revisionId: null, state: null };
        }
        const view = await moderationView("posts", latest.id, context.contentTypeId, user);
        if (!view) throw new Error("Forbidden");
        const revisionId = await saveTranslationWorkingRevision(latest.id, user, view.currentState, input as Record<string, any>, seo);
        return { moderated: true, revisionId, state: view.currentState };
    });
}

export async function authorizeTranslation(
    user: User,
    sourceId: number,
    targetLang = "",
    publish = false,
): Promise<TranslationAccess> {
    const source = await getPost(sourceId);
    if (!source) return { ok: false, error: "Source post not found", status: 404 };
    if (source.status === "trash") return { ok: false, error: "Source post not found", status: 404 };
    const sourceContext = await getEntityAccessContext("posts", sourceId);
    if (!sourceContext.row || sourceContext.bundleMismatch || !canViewEntity(user, sourceContext))
        return { ok: false, error: "Forbidden", status: 403 };
    if (!canEditTranslationTarget(user, source, sourceContext))
        return { ok: false, error: "Forbidden", status: 403 };
    if (publish && !canPublish(user))
        return { ok: false, error: "Forbidden", status: 403 };
    let workflow: DcWorkflow | null;
    try { workflow = await workflowForContext(sourceContext); }
    catch (error: any) { return { ok: false, error: String(error?.message || "Workflow not found."), status: 400 }; }
    if (!targetLang) return { ok: true, source, target: null, sourceContext, targetContext: null, workflow };
    const targetLanguage = await getLanguage(targetLang);
    if (!targetLanguage?.active) return { ok: false, error: "Unknown language", status: 400 };
    if (!await canAuthorInLanguage(user.id, isAdmin(user), targetLang))
        return { ok: false, error: "Forbidden", status: 403 };
    const sibling = (await getPostTranslations(sourceId)).find((s) => s.lang === targetLang);
    const target = sibling ? await getPost(sibling.id) : null;
    if (!target) {
        try { assertTranslationCreateAccess(user, sourceContext); }
        catch { return { ok: false, error: "Forbidden", status: 403 }; }
        return { ok: true, source, target: null, sourceContext, targetContext: null, workflow };
    }
    const targetContext = await getEntityAccessContext("posts", target.id);
    if (!canEditTranslationTarget(user, target, targetContext))
        return { ok: false, error: "Forbidden", status: 403 };
    return { ok: true, source, target, sourceContext, targetContext, workflow };
}

export async function createTranslation(
    sourceId: number,
    targetLang: string,
    user: User,
    opts: CreateTranslationOptions = {},
): Promise<{ id: number; moderation?: TranslationModerationResult } | { error: string; status?: number }> {
    return withTransaction(async () => {
        const db = getDb();
        if (!(await db.one("SELECT id FROM posts WHERE id=$1 FOR UPDATE", sourceId)))
            return { error: "Source post not found", status: 404 };
        const initialContext = await getEntityAccessContext("posts", sourceId);
        await lockTranslationConfiguration(initialContext);
        const access = await authorizeTranslation(user, sourceId, targetLang, !!opts.publish);
        if (!access.ok) return { error: access.error, status: access.status };
        const { source, sourceContext, workflow } = access;

        const siblings = await getPostTranslations(sourceId);
        if (siblings.some((s) => s.lang === targetLang))
            return { error: "A translation in this language already exists", status: 409 };

        const group = siblings.length ? siblings[0].translation_id : sourceId;
        const content = opts.copyContent === false ? [] : source.content;
        const title = opts.title ?? (opts.copyContent === false ? "" : source.title);
        const status: PostStatus = workflow ? "draft" : opts.publish ? "publish" : "draft";
        const input: PostInput = {
            title,
            slug: opts.slug || source.slug,
            content,
            excerpt: opts.copyMeta === false ? "" : source.excerpt,
            status,
            type: source.type,
            parent_id: source.parent_id,
            featured_media_id: opts.copyMeta === false ? null : source.featured_media_id,
            comment_status: source.comment_status,
            sticky: opts.copyMeta === false ? 0 : source.sticky,
            format: source.format,
            menu_order: source.menu_order,
            category_ids: opts.copyMeta === false ? [] : source.categories?.map((c) => c.id) || [],
            tag_ids: opts.copyMeta === false ? [] : source.tags?.map((t) => t.id) || [],
            lang: targetLang,
            translation_id: group,
        };

        const id = await createPost(input, user.id);
        if (sourceContext.contentType) await setEntityBundle("posts", id, sourceContext.contentType.id);
        await db.execute(
            "UPDATE posts SET translation_id=$1 WHERE id=$2 OR translation_id=$2",
            group, sourceId,
        );

        const copied: Record<string, string> = {};
        if (opts.copyMeta !== false && opts.copySeo !== false) {
            const meta = await getPostMeta(sourceId);
            for (const k of SYNC_META_KEYS) if (meta[k]) copied[k] = meta[k];
        }
        if (workflow) {
            const revisionId = await saveTranslationWorkingRevision(id, user, workflow.initial_state, input, copied);
            return { id, moderation: { workflow_id: workflow.id, state: workflow.initial_state, working_revision_id: revisionId } };
        }
        if (Object.keys(copied).length) await setMetaBatch(id, copied);
        return { id };
    });
}

// Duplicate a post into the same language as a brand-new standalone entry.
// It starts its own translation group.
export async function duplicatePost(sourceId: number, user: User, suffix = "copy"): Promise<{ id: number; moderation?: TranslationModerationResult } | { error: string; status?: number }> {
    return withTransaction(async () => {
        const db = getDb();
        const locked = await db.one("SELECT lang FROM posts WHERE id=$1 FOR UPDATE", sourceId);
        if (!locked) return { error: "Source post not found", status: 404 };
        const sourceLanguage = String(locked.lang || (await getDefaultLanguage())?.slug || "");
        const initialContext = await getEntityAccessContext("posts", sourceId);
        await lockTranslationConfiguration(initialContext);
        const access = await authorizeTranslation(user, sourceId, sourceLanguage);
        if (!access.ok) return { error: access.error, status: access.status };
        const { source, sourceContext, workflow } = access;
        try { assertTranslationCreateAccess(user, sourceContext); }
        catch { return { error: "Forbidden", status: 403 }; }
        const input: PostInput = {
            title: `${source.title} (${suffix})`,
            slug: `${source.slug}-${suffix}`,
            content: source.content,
            excerpt: source.excerpt,
            status: "draft",
            type: source.type,
            parent_id: source.parent_id,
            featured_media_id: source.featured_media_id,
            comment_status: source.comment_status,
            format: source.format,
            menu_order: source.menu_order,
            category_ids: source.categories?.map((c) => c.id) || [],
            tag_ids: source.tags?.map((t) => t.id) || [],
            lang: source.lang || "",
        };
        const id = await createPost(input, user.id);
        if (sourceContext.contentType) await setEntityBundle("posts", id, sourceContext.contentType.id);
        const meta = await getPostMeta(sourceId);
        const copied: Record<string, string> = {};
        for (const k of SYNC_META_KEYS) if (meta[k]) copied[k] = meta[k];
        if (workflow) {
            const revisionId = await saveTranslationWorkingRevision(id, user, workflow.initial_state, input, copied);
            return { id, moderation: { workflow_id: workflow.id, state: workflow.initial_state, working_revision_id: revisionId } };
        }
        if (Object.keys(copied).length) await setMetaBatch(id, copied);
        return { id };
    });
}

// Create a target-language sibling for a term (category/tag), sharing its
// translation group. Used by import when a translated term has no sibling yet.
export async function createTermTranslation(sourceId: number, targetLang: string): Promise<number | null> {
    const source = await getTerm(sourceId);
    if (!source) return null;
    const siblings = await getTermTranslations(sourceId);
    if (siblings.some((s) => s.lang === targetLang)) return siblings.find((s) => s.lang === targetLang)!.id;
    const group = siblings.length ? siblings[0].translation_id : sourceId;
    const id = await createTerm({
        taxonomy: source.taxonomy as "category" | "tag",
        name: source.name,
        slug: source.slug,
        description: source.description,
        parent_id: source.parent_id,
        lang: targetLang,
        translation_id: group,
    });
    await getDb().execute("UPDATE terms SET translation_id=$1 WHERE id=$2 OR translation_id=$2", group, sourceId);
    return id;
}

// Bulk translate: create a translation for many source posts at once, in one
// target language. Returns which succeeded and which were skipped (already
// translated) so the UI can report accurately.
export async function bulkTranslate(
    sourceIds: number[],
    targetLang: string,
    user: User,
    opts: CreateTranslationOptions = {},
): Promise<{ created: number[]; skipped: Array<{ id: number; reason: string }> }> {
    const created: number[] = [];
    const skipped: Array<{ id: number; reason: string }> = [];
    for (const id of sourceIds) {
        const res = await createTranslation(id, targetLang, user, opts);
        if ("id" in res) created.push(res.id);
        else skipped.push({ id, reason: res.error });
    }
    return { created, skipped };
}

// Push a source post's shared metadata onto translations the caller may edit.
// Content is never overwritten; only shared metadata and taxonomy assignments.
export async function syncTranslations(sourceId: number, user: User): Promise<{ updated: number[] }> {
    const updated: number[] = [];
    await withTransaction(async () => {
        const db = getDb();
        if (!(await db.one("SELECT id FROM posts WHERE id=$1 FOR UPDATE", sourceId)))
            throw new Error("Source post not found");
        const initialContext = await getEntityAccessContext("posts", sourceId);
        await lockTranslationConfiguration(initialContext);
        const access = await authorizeTranslation(user, sourceId);
        if (!access.ok) throw new Error(access.error);
        const source = access.source;
        const siblings = await getPostTranslations(sourceId);
        const meta = await getPostMeta(sourceId);
        const copied: Record<string, string> = {};
        for (const k of SYNC_META_KEYS) if (meta[k]) copied[k] = meta[k];

        for (const sib of siblings) {
            if (sib.id === sourceId) continue;
            if (!await canAuthorInLanguage(user.id, isAdmin(user), sib.lang)) continue;
            const target = await getPost(sib.id);
            if (!target) continue;
            const targetContext = await getEntityAccessContext("posts", target.id);
            if (!canEditTranslationTarget(user, target, targetContext)) continue;
            await savePostTranslationUpdate(target, user, {
                excerpt: source.excerpt,
                featured_media_id: source.featured_media_id,
                sticky: source.sticky,
                category_ids: source.categories?.map((c) => c.id) || [],
                tag_ids: source.tags?.map((t) => t.id) || [],
            }, copied);
            updated.push(sib.id);
        }
    });
    return { updated };
}

// Ensure every post has a sensible language, lazily, for legacy rows that
// predate multilingual support or were inserted directly.
export async function backfillPostLanguages(): Promise<void> {
    const def = await getDefaultLanguage();
    if (!def) return;
    await getDb().execute("UPDATE posts SET lang=$1 WHERE lang=''", def.slug);
    await getDb().execute("UPDATE posts SET translation_id=id WHERE translation_id=0");
}
