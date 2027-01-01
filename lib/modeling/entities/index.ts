import { getDb, now, withTransaction } from "../../db";
import { entityTypeDef, EntityTypeDef, entityTypeForTable } from "../entityTypes";
import { getPost, updatePost } from "../../posts";
import { setMetaBatch } from "../../postmeta";
import { getContentType } from "../contentTypes";
import { replaceKeyphrases, upsertProfile } from "../../discovery/store";
import { validateProfilePatch } from "../../discovery/service";

// Adapter interface: the generic field/moderation/views engine talks to this,
// so it stays entity-type-agnostic across posts/products/media.
export interface EntityAdapter {
  entityType: EntityTypeDef;
  entityExists(id: number): Promise<boolean>;
  getRow(id: number): Promise<Record<string, any> | null>;
  label(id: number): Promise<string>;
  isPublished(row: Record<string, any>): boolean;
  setPublished(id: number, published: boolean): Promise<void>;
  // Posts only: snapshot a working revision; returns null for non-revisionable.
  snapshotWorkingRevision(id: number, opts: { title?: string; content?: unknown; excerpt?: string; moderationState: string; authorId: number; snapshot?: Record<string, unknown> }): Promise<number | null>;
  // Posts only: promote a working revision into the live row. No-op for others.
  promoteRevision(id: number, revisionId: number, toState: string): Promise<void>;
}

export function adapterFor(entityType: EntityTypeDef): EntityAdapter {
  switch (entityType.id) {
    case "post":
    case "page":
      return postAdapter(entityType);
    case "product":
      return productAdapter;
    case "media":
      return mediaAdapter;
    default:
      throw new Error("This entity type has no adapter.");
  }
}

export function adapterForTable(table: string): EntityAdapter {
  return adapterFor(entityTypeForTable(table));
}

// --- Posts / Pages (revisionable + publishable) ---
function postAdapter(et: EntityTypeDef): EntityAdapter {
  return {
    entityType: et,
    async entityExists(id) {
      return !!(await getDb().one("SELECT id FROM posts WHERE id=$1", id));
    },
    async getRow(id) {
      const p = await getPost(id);
      return p ? (p as unknown as Record<string, any>) : null;
    },
    async label(id) {
      const p = await getPost(id);
      return p ? String(p.title || "untitled") : "";
    },
    isPublished(row) {
      return String(row?.status) === "publish" || String(row?.status) === "private";
    },
    async setPublished(id, published) {
      await getDb().execute("UPDATE posts SET status=$1, updated_at=$2 WHERE id=$3", published ? "publish" : "pending", now(), id);
    },
    async snapshotWorkingRevision(id, opts) {
      return withTransaction(async () => {
        const existing = await getDb().one("SELECT title, content, excerpt, author_id FROM posts WHERE id=$1 FOR UPDATE", id);
        if (!existing) throw new Error("Post not found.");
        await getDb().execute("UPDATE revisions SET is_working=0 WHERE post_id=$1 AND is_working=1", id);
        const r = await getDb().execute(
          "INSERT INTO revisions (post_id,title,content,excerpt,author_id,created_at,moderation_state,is_working,snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
          id,
          opts.title !== undefined ? opts.title : existing.title,
          opts.content !== undefined ? JSON.stringify(opts.content) : existing.content,
          opts.excerpt !== undefined ? opts.excerpt : existing.excerpt || "",
          opts.authorId || existing.author_id,
          now(),
          opts.moderationState,
          1,
          JSON.stringify(opts.snapshot || {}),
        );
        return Number(r.id);
      });
    },
    async promoteRevision(id, revisionId, toState) {
      return withTransaction(async () => {
        const revision = await getDb().one("SELECT * FROM revisions WHERE id=$1 AND post_id=$2 AND is_working=1 FOR UPDATE", revisionId, id);
        if (!revision) throw new Error("Working revision not found.");
        let snapshot: Record<string, any> = {};
        try { snapshot = JSON.parse(revision.snapshot || "{}"); } catch { snapshot = {}; }
        await updatePost(id, {
          title: String(revision.title ?? ""),
          content: Array.isArray(snapshot.content) ? snapshot.content : JSON.parse(revision.content || "[]"),
          excerpt: String(revision.excerpt ?? ""),
          status: "publish",
          slug: snapshot.slug,
          parent_id: snapshot.parent_id,
          featured_media_id: snapshot.featured_media_id,
          comment_status: snapshot.comment_status,
          sticky: snapshot.sticky,
          format: snapshot.format,
          menu_order: snapshot.menu_order,
          category_ids: snapshot.category_ids,
          tag_ids: snapshot.tag_ids,
          scheduled_at: snapshot.scheduled_at,
          lang: snapshot.lang,
        }, { skipRevision: true });
        if (snapshot.seo && typeof snapshot.seo === "object")
          await setMetaBatch(id, snapshot.seo as Record<string, string>);
        const postType = String(snapshot.post_type || "post") as "post" | "page";
        if (snapshot.discovery && typeof snapshot.discovery === "object") {
          const discovery = snapshot.discovery as Record<string, any>;
          if (discovery.profile && typeof discovery.profile === "object") await upsertProfile(postType, id, validateProfilePatch(discovery.profile));
          if (Array.isArray(discovery.keyphrases)) await replaceKeyphrases(postType, id, discovery.keyphrases);
        } else if (snapshot.seo && typeof snapshot.seo === "object") {
          const legacy = snapshot.seo as Record<string, string>;
          await upsertProfile(postType, id, validateProfilePatch({
            seo_title: legacy.seo_title, meta_description: legacy.seo_description,
            canonical_url: legacy.seo_canonical, social_image: legacy.seo_image,
            robots_index: legacy.seo_noindex === "1" ? "noindex" : "inherit",
          }));
        }
        await getDb().execute("UPDATE revisions SET moderation_state=$1, is_working=0 WHERE id=$2", toState, revisionId);
      });
    },
  };
}

// --- Products (publishable, NOT revisionable → live-row transitions only) ---
const productAdapter: EntityAdapter = {
  entityType: entityTypeDef("product"),
  async entityExists(id) {
    return !!(await getDb().one("SELECT id FROM products WHERE id=$1", id));
  },
  async getRow(id) {
    return (await getDb().one("SELECT * FROM products WHERE id=$1", id)) || null;
  },
  async label(id) {
    const p = await getDb().one("SELECT name FROM products WHERE id=$1", id);
    return p ? String(p.name || "untitled") : "";
  },
  isPublished(row) {
    return String(row?.status) === "publish";
  },
  async setPublished(id, published) {
    await getDb().execute("UPDATE products SET status=$1, updated_at=$2 WHERE id=$3", published ? "publish" : "draft", now(), id);
  },
  async snapshotWorkingRevision() {
    return null;
  },
  async promoteRevision() {
    // no-op: products have no revisions
  },
};

// --- Media (NOT publishable, NOT revisionable → no moderation) ---
const mediaAdapter: EntityAdapter = {
  entityType: entityTypeDef("media"),
  async entityExists(id) {
    return !!(await getDb().one("SELECT id FROM media WHERE id=$1", id));
  },
  async getRow(id) {
    return (await getDb().one("SELECT * FROM media WHERE id=$1", id)) || null;
  },
  async label(id) {
    const m = await getDb().one("SELECT title, filename FROM media WHERE id=$1", id);
    return m ? String(m.title || m.filename || "untitled") : "";
  },
  isPublished() {
    return true; // media has no publishable state; always visible
  },
  async setPublished() {
    // no-op: media is not publishable
  },
  async snapshotWorkingRevision() {
    return null;
  },
  async promoteRevision() {
    // no-op
  },
};

// Resolve the adapter for an entity (by table + id) through its bundle.
export async function adapterForEntity(table: string, id: number): Promise<EntityAdapter | null> {
  const bundle = await getDb().one("SELECT content_type_id FROM model_entity_bundles WHERE entity_table=$1 AND entity_id=$2", table, id);
  if (bundle) {
    const ct = await getContentType(Number(bundle.content_type_id));
    if (ct) return adapterFor(entityTypeForTable(table));
  }
  return null;
}