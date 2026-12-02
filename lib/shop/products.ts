import { getDb, now, withTransaction } from "../db";
import { parseJson } from "./core";
import { getLanguages } from "../languages";
import { getSettings } from "../options";
import { invalidateEntityTypeCache } from "../cache";
import { canPublish } from "../auth";
import { ROLE_RANK, type User } from "../types";
import { assertEntityAccess, canAccessEntity, canViewEntity, getEntityAccessContext, isManager, parseAccessRules } from "../modeling/access";
import { getContentType, type DcContentType } from "../modeling/contentTypes";
import { resolveBundleEntityType } from "../modeling/entityTypes";
import { getWorkflow, type DcWorkflow } from "../modeling/workflows";
import { setEntityBundle } from "../modeling/entityBundles";
import { getProfile, listKeyphrases, replaceKeyphrases, upsertProfile } from "../discovery/store";
import { validateProfilePatch } from "../discovery/service";
import { recordDiscoverySlugRedirect } from "../discovery/redirects/history";

export const PRODUCT_CACHE_ENTITY_TYPE = "products";

export async function invalidateProductCache(): Promise<void> {
    for (const language of await getLanguages(false)) await invalidateEntityTypeCache(language.slug, PRODUCT_CACHE_ENTITY_TYPE);
}
export interface ProductFile {
    name: string;
    file: string;
}
export interface ProductImage {
    id?: number;
    src: string;
    alt?: string;
}
export interface ShopProduct {
    id: number;
    type: string;
    parent_id: number;
    name: string;
    slug: string;
    description: string;
    short_description: string;
    status: string;
    moderation_state?: string | null;
    sku: string;
    regular_price: number | null;
    sale_price: number | null;
    price: number | null;
    stock_status: string;
    stock_quantity: number | null;
    manage_stock: number;
    virtual: number;
    downloadable: number;
    featured: number;
    catalog_visibility: string;
    weight: string;
    length: string;
    width: string;
    height: string;
    shipping_class: string;
    tax_class: string;
    images: ProductImage[];
    attributes: any[];
    default_attributes: any[];
    children: number[];
    files: ProductFile[];
    download_limit: number;
    download_expiry: number;
    tax_status: string;
    rating_count: number;
    average_rating: number;
    total_sales: number;
    created_at: string;
    updated_at: string;
    categories?: {
        id: number;
        name: string;
        slug: string;
    }[];
    tags?: {
        id: number;
        name: string;
        slug: string;
    }[];
    variations?: ShopProduct[];
    grouped?: ShopProduct[];
    free_download?: boolean;
    on_sale?: boolean;
    download_count?: number;
    discovery?: {
        profile: Awaited<ReturnType<typeof getProfile>>;
        keyphrases: Awaited<ReturnType<typeof listKeyphrases>>;
    };
}
export function slugify(s: string): string {
    return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "product";
}
async function termsFor(productId: number, taxonomy: string) {
    return (await getDb().many("SELECT t.id, t.name, t.slug FROM terms t JOIN term_relationships r ON r.term_id=t.id WHERE r.post_id=$1 AND t.taxonomy=$2 ORDER BY t.name", productId, taxonomy));
}
async function canHydrateChild(row: any, viewer: User | null | undefined): Promise<boolean> {
    if (viewer === undefined) return true;
    const context = await getEntityAccessContext("products", Number(row.id));
    return !!context.row && canViewEntity(viewer, context);
}

export async function hydrateProduct(row: any, opts: {
    relations?: boolean;
    viewer?: User | null;
} = {}): Promise<ShopProduct> {
    const p: ShopProduct = {
        ...row,
        images: parseJson(row.images, []),
        attributes: parseJson(row.attributes, []),
        default_attributes: parseJson(row.default_attributes, []),
        children: parseJson(row.children, []),
        files: parseJson(row.files, []),
        regular_price: row.regular_price == null ? null : Number(row.regular_price),
        sale_price: row.sale_price == null ? null : Number(row.sale_price),
        price: row.price == null ? null : Number(row.price),
        stock_quantity: row.stock_quantity == null ? null : Number(row.stock_quantity),
        rating_count: Number(row.rating_count || 0),
        average_rating: Number(row.average_rating || 0),
        total_sales: Number(row.total_sales || 0),
    };
    p.on_sale = p.sale_price != null && p.regular_price != null && p.sale_price < p.regular_price;
    p.free_download = isFreeDownloadable(p);
    p.download_count = Number(((await getDb().one("SELECT COUNT(*) c FROM downloads WHERE product_id=$1", p.id)) as any).c);
    if (opts.relations !== false) {
        p.categories = (await termsFor(p.id, "product_cat"));
        p.tags = (await termsFor(p.id, "product_tag"));
        if (p.type === "variable") {
            const children = (await getDb().many("SELECT * FROM products WHERE parent_id=$1 AND type='variation' ORDER BY id", p.id)) as any[];
            p.variations = (await Promise.all((await Promise.all(children.map(async (child) => (await canHydrateChild(child, opts.viewer) ? child : null)))).filter(Boolean).map(async (child: any) => (await hydrateProduct(child, { relations: false, viewer: opts.viewer })))));
        }
        if (p.type === "grouped") {
            const children = (await Promise.all(p.children.map(async (id) => (await getDb().one("SELECT * FROM products WHERE id=$1", id))))).filter(Boolean) as any[];
            p.grouped = (await Promise.all((await Promise.all(children.map(async (child) => (await canHydrateChild(child, opts.viewer) ? child : null)))).filter(Boolean).map(async (child: any) => (await hydrateProduct(child, { relations: false, viewer: opts.viewer })))));
        }
    }
    return p;
}
// A free download must have no price, be downloadable and published, and not be grouped.
export function isFreeDownloadable(p: {
    price?: number | null;
    downloadable?: number;
    status?: string;
    type?: string;
}): boolean {
    const price = p.price == null ? 0 : Number(p.price);
    return !!p.downloadable && price <= 0 && p.status === "publish" && p.type !== "grouped";
}
export async function getProduct(
    idOrSlug: number | string,
    viewer?: User | null,
    options: { discovery?: boolean } = {},
): Promise<ShopProduct | null> {
    const row = typeof idOrSlug === "number"
        ? (await getDb().one("SELECT * FROM products WHERE id=$1", idOrSlug)) : (await getDb().one("SELECT * FROM products WHERE slug=$1 OR id=$2", idOrSlug, Number(idOrSlug) || -1));
    if (!row) return null;
    const product = await hydrateProduct(row, { viewer });
    if (options.discovery) {
        product.discovery = {
            profile: await getProfile("product", product.id),
            keyphrases: await listKeyphrases("product", product.id),
        };
    }
    return product;
}

export function compileProductViewAccessPredicate(
    contentTypes: Array<Pick<DcContentType, "id" | "access" | "entity_type" | "base_type">>,
    viewer: User | null,
    params: unknown[],
): string {
    const rank = viewer ? ROLE_RANK[viewer.role] ?? 0 : 0;
    const cases = contentTypes.map((contentType) => {
        const idParam = `$${params.length + 1}`;
        params.push(Number(contentType.id));
        const rules = parseAccessRules(contentType.access);
        let decision = "FALSE";
        if (rules.valid && resolveBundleEntityType(contentType).table === "products") {
            if (!rules.configured || rank >= ROLE_RANK.editor) decision = "TRUE";
            else if (rules.view_roles?.length) {
                const minimum = Math.min(...rules.view_roles.map((role) => ROLE_RANK[role]));
                decision = `($${params.length + 1} >= $${params.length + 2})`;
                params.push(rank, minimum);
            }
        }
        return `WHEN ${idParam} THEN ${decision}`;
    }).join(" ");
    const accessCase = cases ? `CASE pct.id ${cases} ELSE FALSE END` : "FALSE";
    return `NOT EXISTS (
      SELECT 1 FROM model_entity_bundles pb
      LEFT JOIN model_content_types pct ON pct.id=pb.content_type_id
      WHERE pb.entity_table='products' AND pb.entity_id=p.id
        AND (pct.id IS NULL OR NOT (${accessCase}))
    )`;
}

export async function listProducts(q: {
    search?: string;
    status?: string;
    type?: string;
    category?: string;
    tag?: string;
    featured?: boolean;
    onSale?: boolean;
    free?: boolean;
    include?: number[];
    exclude?: number[];
    orderby?: string;
    order?: string;
    page?: number;
    perPage?: number;
    visibility?: boolean;
    viewer?: User | null;
}): Promise<{
    items: ShopProduct[];
    total: number;
    pages: number;
}> {
    const db = getDb();
    const where: string[] = ["p.type != 'variation'"];
    const params: unknown[] = [];
    if (q.status && q.status !== "any") {
        where.push(`p.status=$${params.length + 1}`);
        params.push(q.status);
    }
    else if (!q.status) {
        where.push("p.status='publish'");
    }
    if (q.type) {
        where.push(`p.type=$${params.length + 1}`);
        params.push(q.type);
    }
    if (q.search) {
        where.push(`(p.name LIKE $${params.length + 1} OR p.sku LIKE $${params.length + 2} OR p.description LIKE $${params.length + 3})`);
        const s = `%${q.search}%`;
        params.push(s, s, s);
    }
    if (q.featured)
        where.push("p.featured=1");
    if (q.onSale)
        where.push("p.sale_price IS NOT NULL AND p.regular_price IS NOT NULL AND p.sale_price < p.regular_price");
    if (q.free)
        where.push("p.downloadable=1 AND (p.price IS NULL OR p.price<=0)");
    if (q.include?.length) {
        where.push(`p.id IN (${q.include.map((_, i) => `$${params.length + i + 1}`).join(",")})`);
        params.push(...q.include);
    }
    if (q.exclude?.length) {
        where.push(`p.id NOT IN (${q.exclude.map((_, i) => `$${params.length + i + 1}`).join(",")})`);
        params.push(...q.exclude);
    }
    if (q.visibility)
        where.push("p.catalog_visibility != 'hidden'");
    if (q.category) {
        where.push(`p.id IN (SELECT r.post_id FROM term_relationships r JOIN terms t ON t.id=r.term_id WHERE t.taxonomy='product_cat' AND (t.slug=$${params.length + 1} OR t.id=$${params.length + 2}))`);
        params.push(q.category, Number(q.category) || -1);
    }
    if (q.tag) {
        where.push(`p.id IN (SELECT r.post_id FROM term_relationships r JOIN terms t ON t.id=r.term_id WHERE t.taxonomy='product_tag' AND (t.slug=$${params.length + 1} OR t.id=$${params.length + 2}))`);
        params.push(q.tag, Number(q.tag) || -1);
    }
    const sortMap: Record<string, string> = {
        date: "created_at", title: "name", price: "price", popularity: "total_sales",
        rating: "average_rating", menu_order: "id", modified: "updated_at",
    };
    const col = sortMap[q.orderby || "date"] || "created_at";
    const dir = (q.order || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
    const perPage = Math.min(Number(q.perPage) || 12, 100);
    const page = Math.max(Number(q.page) || 1, 1);
    const viewer = q.viewer ?? null;
    const accessTypes = await db.many("SELECT id,access,entity_type,base_type FROM model_content_types");
    where.push(compileProductViewAccessPredicate(accessTypes, viewer, params));
    const accessWhereSql = `WHERE ${where.join(" AND ")}`;
    const total = Number(((await db.one(`SELECT COUNT(*) c FROM products p ${accessWhereSql}`, ...params)) as any).c);
    const rows = await db.many(`SELECT p.* FROM products p ${accessWhereSql} ORDER BY p.${col} ${dir}, p.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, ...params, perPage, (page - 1) * perPage);
    return { items: (await Promise.all(rows.map(async (r: any) => (await hydrateProduct(r, { viewer }))))), total, pages: Math.max(1, Math.ceil(total / perPage)) };
}
const PRODUCT_COLS = [
    "type", "parent_id", "name", "slug", "description", "short_description", "status", "sku",
    "regular_price", "sale_price", "price", "stock_status", "stock_quantity", "manage_stock",
    "virtual", "downloadable", "featured", "catalog_visibility", "weight", "length", "width", "height",
    "shipping_class", "tax_class", "images", "attributes",
    "default_attributes", "children", "files", "download_limit", "download_expiry", "tax_status",
];
export function normalizeProductInput(input: Record<string, any>, existing?: any, moderated = false): Record<string, any> {
    const v: Record<string, any> = {};
    const src = { ...(existing || {}), ...input };
    v.type = src.type || "simple";
    v.parent_id = Number(src.parent_id || 0);
    v.name = String(src.name ?? "").trim();
    v.slug = src.slug ? slugify(String(src.slug)) : slugify(v.name);
    v.description = String(src.description ?? "");
    v.short_description = String(src.short_description ?? "");
    // Moderated products never accept a direct status write. New rows start in
    // draft; existing rows keep their live status until applyTransition runs.
    v.status = moderated
        ? String(existing?.status || "draft")
        : String(src.status || existing?.status || "publish");
    v.sku = String(src.sku ?? "");
    const reg = src.regular_price === "" || src.regular_price == null ? 0 : Number(src.regular_price);
    const sale = src.sale_price === "" || src.sale_price == null ? null : Number(src.sale_price);
    v.regular_price = reg;
    v.sale_price = sale;
    const pricesChanged = input.regular_price !== undefined || input.sale_price !== undefined;
    v.price = input.price != null && input.price !== "" ? Number(input.price) : pricesChanged ? sale ?? reg : src.price ?? sale ?? reg;
    if ([reg, sale, v.price].some((price) => price !== null && (!Number.isFinite(price) || price < 0)))
        throw new Error("Prices must be non-negative numbers.");
    v.stock_status = src.stock_status || "instock";
    v.stock_quantity = src.stock_quantity === "" || src.stock_quantity == null ? null : Number(src.stock_quantity);
    v.manage_stock = src.manage_stock ? 1 : 0;
    v.virtual = src.virtual ? 1 : 0;
    v.downloadable = src.downloadable ? 1 : 0;
    v.featured = src.featured ? 1 : 0;
    v.catalog_visibility = src.catalog_visibility || "visible";
    v.weight = String(src.weight ?? "");
    v.length = String(src.length ?? "");
    v.width = String(src.width ?? "");
    v.height = String(src.height ?? "");
    v.shipping_class = String(src.shipping_class ?? "").trim();
    v.tax_class = String(src.tax_class ?? "").trim();
    v.images = JSON.stringify(src.images ?? []);
    v.attributes = JSON.stringify(src.attributes ?? []);
    v.default_attributes = JSON.stringify(src.default_attributes ?? []);
    v.children = JSON.stringify(src.children ?? []);
    v.files = JSON.stringify(src.files ?? []);
    v.download_limit = Number(src.download_limit ?? -1);
    v.download_expiry = Number(src.download_expiry ?? -1);
    v.tax_status = src.tax_status || "taxable";
    return v;
}

async function workflowForContentType(contentType: DcContentType | null): Promise<DcWorkflow | null> {
    if (contentType?.workflow_id == null) return null;
    const workflow = await getWorkflow(contentType.workflow_id);
    const initial = workflow?.states.find((state) => state.state === workflow.initial_state);
    if (!workflow || !initial) throw new Error("Workflow not found.");
    if (initial.published) throw new Error("Product workflow initial state must be unpublished.");
    return workflow;
}

async function resolveCreatePlan(input: Record<string, any>, user: User): Promise<{ contentTypeId: number | null; workflow: DcWorkflow | null }> {
    if (input.content_type_id === undefined || input.content_type_id === null || input.content_type_id === "") {
        if (!isManager(user)) throw new Error("Forbidden");
        return { contentTypeId: null, workflow: null };
    }
    const contentTypeId = Number(input.content_type_id);
    if (!Number.isSafeInteger(contentTypeId) || contentTypeId <= 0)
        throw new Error("Invalid content type.");
    if (!(await getDb().one("SELECT id FROM model_content_types WHERE id=$1 FOR UPDATE", contentTypeId)))
        throw new Error("Content type not found.");
    const contentType = await getContentType(contentTypeId);
    if (!contentType) throw new Error("Content type not found.");
    if (resolveBundleEntityType(contentType).table !== "products")
        throw new Error("Content type does not match this entity.");
    if (!canAccessEntity(user, "create", { access: contentType.access, ownerUserId: user.id, exists: true }))
        throw new Error("Forbidden");
    if (contentType.workflow_id != null && !(await getDb().one("SELECT id FROM model_workflows WHERE id=$1 FOR UPDATE", contentType.workflow_id)))
        throw new Error("Workflow not found.");
    return { contentTypeId, workflow: await workflowForContentType(contentType) };
}

async function assertProductAccess(user: User, action: "edit" | "delete", entityId: number): Promise<{ contentTypeId: number | null; workflow: DcWorkflow | null; row: Record<string, any> }> {
    const locked = await getDb().one("SELECT * FROM products WHERE id=$1 FOR UPDATE", entityId);
    if (!locked) throw new Error("Product not found.");
    let context = await getEntityAccessContext("products", entityId);
    if (!context.row) throw new Error("Product not found.");
    if (context.bundleMismatch) throw new Error("Forbidden");
    if (context.contentType) {
        if (!(await getDb().one("SELECT id FROM model_content_types WHERE id=$1 FOR UPDATE", context.contentType.id)))
            throw new Error("Content type not found.");
        context = await getEntityAccessContext("products", entityId);
        if (!context.row || context.bundleMismatch) throw new Error("Forbidden");
        await assertEntityAccess(user, action, context);
    }
    else if (!isManager(user)) throw new Error("Forbidden");
    let workflow: DcWorkflow | null = null;
    if (context.contentType?.workflow_id != null) {
        if (!(await getDb().one("SELECT id FROM model_workflows WHERE id=$1 FOR UPDATE", context.contentType.workflow_id)))
            throw new Error("Workflow not found.");
        workflow = await workflowForContentType(context.contentType);
    }
    return { contentTypeId: context.contentTypeId, workflow, row: context.row };
}

function assertProductPublishPermission(user: User, status: string): void {
    if (["publish", "private", "future"].includes(status) && !canPublish(user))
        throw new Error("Forbidden");
}

async function saveProductDiscovery(id: number, payload: unknown): Promise<void> {
    if (payload === undefined) return;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid discovery payload.");
    const data = payload as Record<string, any>;
    if (data.profile !== undefined) await upsertProfile("product", id, validateProfilePatch(data.profile));
    if (data.keyphrases !== undefined) await replaceKeyphrases("product", id, data.keyphrases);
}

export async function createProduct(input: Record<string, any>, user: User): Promise<ShopProduct> {
    return withTransaction(async () => {
        const db = getDb();
        const parentId = Number(input.parent_id || 0);
        if (parentId > 0 && !(await db.one("SELECT id FROM products WHERE id=$1 FOR UPDATE", parentId)))
            throw new Error("Parent product not found.");
        const plan = await resolveCreatePlan(input, user);
        const v = normalizeProductInput(input, undefined, !!plan.workflow);
        if (!v.name)
            throw new Error("Product name is required.");
        if (!plan.workflow) assertProductPublishPermission(user, v.status);
        const t = now();
        const cols = plan.workflow ? [...PRODUCT_COLS, "moderation_state", "created_at", "updated_at"] : [...PRODUCT_COLS, "created_at", "updated_at"];
        const vals = cols.map((c) => c === "moderation_state" ? plan.workflow!.initial_state : (c === "created_at" || c === "updated_at" ? t : v[c]));
        const r = (await db.execute(`INSERT INTO products (${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, ...vals));
        const id = Number(r.id);
        if (plan.contentTypeId != null) await setEntityBundle("products", id, plan.contentTypeId);
        (await syncTerms(id, input.categories, "product_cat"));
        (await syncTerms(id, input.tags, "product_tag"));
        await saveProductDiscovery(id, input.discovery);
        return (await getProduct(id, user, { discovery: true }))!;
    });
}
export async function updateProduct(id: number, input: Record<string, any>, user: User): Promise<ShopProduct> {
    return withTransaction(async () => {
        const db = getDb();
        const plan = await assertProductAccess(user, "edit", id);
        if (input.content_type_id !== undefined && input.content_type_id !== null && input.content_type_id !== "") {
            const requestedContentTypeId = Number(input.content_type_id);
            if (!Number.isSafeInteger(requestedContentTypeId) || requestedContentTypeId <= 0)
                throw new Error("Invalid content type.");
            if (requestedContentTypeId !== plan.contentTypeId)
                throw new Error("Content type does not match this product.");
        }
        const existing = plan.row;
        if (plan.workflow) {
            const state = String(existing.moderation_state || plan.workflow.initial_state);
            if (state !== plan.workflow.initial_state || ["publish", "private", "future"].includes(String(existing.status)))
                throw new Error("Product must be in the initial unpublished workflow state before editing.");
        }
        const ex = (await hydrateProduct(existing, { viewer: user }));
        const v = normalizeProductInput(input, {
            ...ex,
            regular_price: ex.regular_price, sale_price: ex.sale_price, price: ex.price,
            stock_quantity: ex.stock_quantity,
            images: input.images ?? ex.images, attributes: input.attributes ?? ex.attributes,
            default_attributes: input.default_attributes ?? ex.default_attributes,
            children: input.children ?? ex.children, files: input.files ?? ex.files,
        }, !!plan.workflow);
        if (!plan.workflow && input.status !== undefined) assertProductPublishPermission(user, v.status);
        const values = PRODUCT_COLS.map((c) => v[c]);
        const assignments = PRODUCT_COLS.map((c, i) => `${c}=$${i + 1}`);
        let next = values.length + 1;
        assignments.push(`updated_at=$${next++}`);
        values.push(now());
        if (plan.workflow) {
            assignments.push(`moderation_state=$${next++}`);
            values.push(plan.workflow.initial_state);
        }
        (await db.execute(`UPDATE products SET ${assignments.join(",")} WHERE id=$${next}`, ...values, id));
        if (input.categories !== undefined)
            (await syncTerms(id, input.categories, "product_cat"));
        if (input.tags !== undefined)
            (await syncTerms(id, input.tags, "product_tag"));
        if (v.type !== "variation" && v.slug !== ex.slug) {
            const settings = await getSettings();
            await recordDiscoverySlugRedirect("product", ex.slug, v.slug, settings.default_language || "en", (slug) => `/collection/items/${slug}`);
        }
        await saveProductDiscovery(id, input.discovery);
        return (await getProduct(id, user, { discovery: true }))!;
    });
}
export async function syncTerms(productId: number, terms: any[] | undefined, taxonomy: string) {
    return withTransaction(async () => {
        if (terms === undefined)
            return;
        const db = getDb();
        const existing = (await db.many("SELECT r.term_id FROM term_relationships r JOIN terms t ON t.id=r.term_id WHERE r.post_id=$1 AND t.taxonomy=$2", productId, taxonomy)).map((r: any) => r.term_id);
        (await db.execute("DELETE FROM term_relationships WHERE post_id=$1 AND term_id = ANY($2::int[])", productId, existing));
        for (const t of terms) {
            let termId: number;
            if (typeof t === "number")
                termId = t;
            else if (t?.id)
                termId = Number(t.id);
            else if (t?.name) {
                const slug = slugify(String(t.name));
                const found = (await db.one("SELECT id FROM terms WHERE taxonomy=$1 AND slug=$2", taxonomy, slug));
                termId = found ? found.id : Number((await db.execute("INSERT INTO terms (taxonomy,name,slug,description,parent_id) VALUES ($1,$2,$3,'',0) RETURNING id", taxonomy, String(t.name), slug)).id);
            }
            else
                continue;
            (await db.execute("INSERT INTO term_relationships (post_id,term_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", productId, termId));
        }
    });
}
export async function deleteProduct(id: number, user: User) {
    return withTransaction(async () => {
        const db = getDb();
        await assertProductAccess(user, "delete", id);
        const children = (await db.many("SELECT id FROM products WHERE parent_id=$1", id)).map((row: any) => Number(row.id));
        // Deleting a variable parent also deletes its variations. Each configured
        // child bundle must independently grant delete access.
        for (const childId of children) await assertProductAccess(user, "delete", childId);
        const ids = [id, ...children];
        (await db.execute("DELETE FROM term_relationships WHERE post_id=ANY($1::int[])", ids));
        (await db.execute("DELETE FROM cart_items WHERE product_id=ANY($1::int[]) OR variation_id=ANY($1::int[])", ids));
        (await db.execute("DELETE FROM reviews WHERE product_id=ANY($1::int[])", ids));
        (await db.execute("DELETE FROM download_tokens WHERE product_id=ANY($1::int[]) OR variation_id=ANY($1::int[])", ids));
        (await db.execute("DELETE FROM model_field_values WHERE entity_table='products' AND entity_id=ANY($1::int[])", ids));
        (await db.execute("DELETE FROM model_entity_bundles WHERE entity_table='products' AND entity_id=ANY($1::int[])", ids));
        // Order lines and download history retain their historical product snapshots.
        (await db.execute("DELETE FROM products WHERE parent_id=$1", id));
        (await db.execute("DELETE FROM products WHERE id=$1", id));
    });
}
export async function adjustStock(productId: number, delta: number) {
    const changed = await withTransaction(async () => {
        const db = getDb();
        const row = (await db.one("SELECT manage_stock, stock_quantity, stock_status FROM products WHERE id=$1 FOR UPDATE", productId));
        if (!row || !row.manage_stock || row.stock_quantity == null)
            return false;
        const q = Number(row.stock_quantity) + delta;
        if (q < 0)
            throw new Error("Insufficient stock to fulfil this order.");
        (await db.execute("UPDATE products SET stock_quantity=$1, stock_status=$2 WHERE id=$3", q, q > 0 ? "instock" : "outofstock", productId));
        return true;
    });
    if (changed) await invalidateProductCache();
}
export async function bumpSales(productId: number, qty: number) {
    (await getDb().execute("UPDATE products SET total_sales=total_sales+$1 WHERE id=$2", qty, productId));
    await invalidateProductCache();
}
export async function refreshRating(productId: number) {
    const db = getDb();
    const agg = (await db.one("SELECT COUNT(*) c, AVG(rating) a FROM reviews WHERE product_id=$1 AND status='approved'", productId)) as any;
    (await db.execute("UPDATE products SET rating_count=$1, average_rating=$2 WHERE id=$3", agg.c || 0, agg.a ? Math.round(agg.a * 100) / 100 : 0, productId));
    await invalidateProductCache();
}
export async function productTerms(taxonomy: string) {
    return (await getDb().many("SELECT * FROM terms WHERE taxonomy=$1 ORDER BY name", taxonomy));
}
