import assert from "node:assert/strict";
import test from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("product bundle ACLs, workflow status, list totals, and model-row cleanup", { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl!;
  const { getDb, closeDb, now } = await import("../lib/db");
  const { createUser, getUser } = await import("../lib/users");
  const { createWorkflow, addState, addTransition, deleteWorkflow } = await import("../lib/modeling/workflows");
  const { createContentType, deleteContentType } = await import("../lib/modeling/contentTypes");
  const { applyTransition } = await import("../lib/modeling/moderation");
  const { createProduct, updateProduct, deleteProduct, listProducts } = await import("../lib/shop/products");

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const search = `acl-product-${suffix}`;
  const userIds: number[] = [];
  const productIds: number[] = [];
  let workflowId = 0;
  let contentTypeId = 0;
  let malformedContentTypeId = 0;

  async function user(role: string, name: string) {
    const id = await createUser({
      username: `${name}_${suffix}`,
      email: null,
      password_hash: null,
      display_name: name,
      role,
    });
    userIds.push(id);
    return (await getUser(id))!;
  }

  try {
    await getDb().one("SELECT 1");
    const author = await user("author", "product_author");
    const contributor = await user("contributor", "product_contributor");
    const editor = await user("editor", "product_editor");

    const workflow = await createWorkflow({ machine_name: `product_acl_${suffix}`, label: "Product ACL" });
    workflowId = workflow.id;
    await addState(workflowId, { state: "published", label: "Published", published: true, weight: 1 });
    const publish = await addTransition(workflowId, { from_state: "draft", to_state: "published", min_role: "author", label: "Publish" });
    const contentType = await createContentType({
      machine_name: `product_acl_${suffix}`,
      label: "Product ACL",
      base_type: "custom",
      entity_type: "product",
      workflow_id: workflowId,
      access: {
        view_roles: ["editor"],
        create_roles: ["author"],
        edit_roles: ["author"],
        delete_roles: ["editor"],
      },
    });
    contentTypeId = contentType.id;
    const malformed = await createContentType({
      machine_name: `product_bad_acl_${suffix}`,
      label: "Malformed ACL",
      base_type: "custom",
      entity_type: "product",
      access: { edit_roles: "author" },
    });
    malformedContentTypeId = malformed.id;

    await assert.rejects(() => createProduct({ name: search, content_type_id: contentTypeId }, contributor), /Forbidden/);
    await assert.rejects(() => createProduct({ name: search }, contributor), /Forbidden/);
    await assert.rejects(() => createProduct({ name: search, content_type_id: malformedContentTypeId }, editor), /Forbidden/);

    const product = await createProduct({
      name: search,
      slug: search,
      type: "variable",
      content_type_id: contentTypeId,
      status: "publish",
    }, author);
    productIds.push(product.id);
    assert.equal(product.status, "draft");
    assert.equal(product.moderation_state, "draft");

    const updated = await updateProduct(product.id, { name: search, status: "publish" }, author);
    assert.equal(updated.status, "draft");
    await assert.rejects(() => deleteProduct(product.id, author), /Forbidden/);
    await applyTransition("products", product.id, publish.id, author);
    assert.equal((await listProducts({ include: [product.id], viewer: editor })).items[0]?.status, "publish");
    assert.equal((await listProducts({ include: [product.id], viewer: author })).total, 0);

    const variation = await createProduct({
      name: `${search} variation`,
      slug: `${search}-variation`,
      type: "variation",
      parent_id: product.id,
      content_type_id: contentTypeId,
      status: "draft",
    }, editor);
    productIds.push(variation.id);

    const legacy = await createProduct({ name: search, slug: `${search}-public`, status: "publish" }, editor);
    productIds.push(legacy.id);
    const publicList = await listProducts({ search, status: "publish", viewer: null });
    const editorList = await listProducts({ search, status: "publish", viewer: editor });
    assert.equal(publicList.total, 1);
    assert.equal(publicList.items[0]?.id, legacy.id);
    assert.equal(editorList.total, 2);

    const field = await getDb().execute(
      "INSERT INTO model_fields (content_type_id,machine_name,label,field_type,created_at) VALUES ($1,'sku_note','SKU note','text',$2) RETURNING id",
      contentTypeId,
      now(),
    );
    for (const id of [product.id, variation.id]) {
      await getDb().execute(
        "INSERT INTO model_field_values (entity_table,entity_type,entity_id,field_id,value,created_at) VALUES ('products','product',$1,$2,'\"note\"',$3)",
        id,
        field.id,
        now(),
      );
    }

    await deleteProduct(product.id, editor);
    assert.equal(await getDb().one("SELECT id FROM products WHERE id=$1", product.id), undefined);
    assert.equal(await getDb().one("SELECT id FROM products WHERE id=$1", variation.id), undefined);
    assert.equal(await getDb().one("SELECT entity_id FROM model_entity_bundles WHERE entity_table='products' AND entity_id=$1", product.id), undefined);
    assert.equal(await getDb().one("SELECT entity_id FROM model_entity_bundles WHERE entity_table='products' AND entity_id=$1", variation.id), undefined);
    assert.equal(await getDb().one("SELECT entity_id FROM model_field_values WHERE entity_table='products' AND entity_id=$1", product.id), undefined);
    assert.equal(await getDb().one("SELECT entity_id FROM model_field_values WHERE entity_table='products' AND entity_id=$1", variation.id), undefined);
    await deleteProduct(legacy.id, editor);
  }
  finally {
    const db = getDb();
    for (const id of productIds.reverse()) {
      try { await deleteProduct(id, { id: 0, username: "cleanup", email: null, display_name: "Cleanup", role: "administrator", bio: "", created_at: "" }); }
      catch { /* The test may already have deleted the row. */ }
    }
    if (malformedContentTypeId) await deleteContentType(malformedContentTypeId);
    if (contentTypeId) await deleteContentType(contentTypeId);
    if (workflowId) await deleteWorkflow(workflowId);
    for (const id of userIds.reverse()) await db.execute("DELETE FROM users WHERE id=$1", id);
    await closeDb();
  }
});

test("translation create, sync, and machine translation enforce ACLs and save moderated working revisions", { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl!;
  const { getDb, closeDb } = await import("../lib/db");
  const { createUser, getUser } = await import("../lib/users");
  const { createPost, getPost, updatePost } = await import("../lib/posts");
  const { setMetaBatch, getPostMeta } = await import("../lib/postmeta");
  const { createLanguage, deleteLanguage, getLanguages } = await import("../lib/languages");
  const { createWorkflow, addState, addTransition, deleteWorkflow } = await import("../lib/modeling/workflows");
  const { createContentType, deleteContentType } = await import("../lib/modeling/contentTypes");
  const { setEntityBundle, getEntityBundle } = await import("../lib/modeling/entityBundles");
  const { applyTransition } = await import("../lib/modeling/moderation");
  const { createTranslation, syncTranslations } = await import("../lib/translations");
  const { hardDeletePost } = await import("../lib/api-posts");
  const { createService, translatePost } = await import("../lib/machine-translation");

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const userIds: number[] = [];
  const postIds: number[] = [];
  const languageIds: number[] = [];
  let workflowId = 0;
  let contentTypeId = 0;
  let serviceId = 0;
  const originalFetch = globalThis.fetch;

  async function user(role: string, name: string) {
    const id = await createUser({
      username: `${name}_${suffix}`,
      email: null,
      password_hash: null,
      display_name: name,
      role,
    });
    userIds.push(id);
    return (await getUser(id))!;
  }

  async function language(name: string, slug: string) {
    const created = await createLanguage({ name, slug, active: true });
    languageIds.push(created.id);
    return created;
  }

  async function latestRevision(postId: number) {
    return getDb().one("SELECT * FROM revisions WHERE post_id=$1 AND is_working=1 ORDER BY id DESC LIMIT 1", postId) as Promise<any | undefined>;
  }

  try {
    await getDb().one("SELECT 1");
    const author = await user("author", "translation_author");
    const contributor = await user("contributor", "translation_contributor");
    const existingLanguages = await getLanguages(false);
    const sourceLanguage = existingLanguages[0] || await language("Source language", "en");
    const targetLanguage = await language("Translation target", "tq");
    const machineLanguage = await language("Machine target", "mq");
    const legacyLanguage = await language("Legacy target", "lq");

    const workflow = await createWorkflow({ machine_name: `translation_acl_${suffix}`, label: "Translation ACL" });
    workflowId = workflow.id;
    await addState(workflowId, { state: "published", label: "Published", published: true, weight: 1 });
    const publish = await addTransition(workflowId, { from_state: "draft", to_state: "published", min_role: "author", label: "Publish" });
    const contentType = await createContentType({
      machine_name: `translation_acl_${suffix}`,
      label: "Translation ACL",
      base_type: "post",
      entity_type: "post",
      workflow_id: workflowId,
      access: { view_roles: ["author"], create_roles: ["author"], edit_roles: ["author"] },
    });
    contentTypeId = contentType.id;

    const sourceId = await createPost({
      type: "post",
      title: `Source ${suffix}`,
      slug: `source-${suffix}`,
      content: [{ id: "source", type: "paragraph", attrs: { text: "Source body" } }],
      excerpt: "Source excerpt",
      status: "draft",
      lang: sourceLanguage.slug,
    }, author.id);
    postIds.push(sourceId);
    await setEntityBundle("posts", sourceId, contentTypeId);
    await setMetaBatch(sourceId, { seo_title: "Source SEO" });

    const denied = await createTranslation(sourceId, targetLanguage.slug, contributor, { publish: true });
    assert.ok("error" in denied);
    assert.equal(denied.status, 403);

    const created = await createTranslation(sourceId, targetLanguage.slug, author, { publish: true });
    assert.ok("id" in created);
    assert.ok(created.moderation?.working_revision_id);
    postIds.push(created.id);
    const target = (await getPost(created.id))!;
    assert.equal(target.status, "draft");
    assert.equal(target.lang, targetLanguage.slug);
    assert.equal(await getEntityBundle("posts", created.id), contentTypeId);

    await updatePost(sourceId, { excerpt: "Synced source excerpt" });
    await setMetaBatch(sourceId, { seo_title: "Synced source SEO" });
    await syncTranslations(sourceId, author);
    const syncedRevision = await latestRevision(created.id);
    assert.ok(syncedRevision);
    assert.equal(JSON.parse(syncedRevision.snapshot).excerpt, "Synced source excerpt");
    assert.equal(JSON.parse(syncedRevision.snapshot).seo.seo_title, "Synced source SEO");
    assert.equal((await getPost(created.id))?.excerpt, "Source excerpt");

    await applyTransition("posts", created.id, publish.id, author, syncedRevision.id);
    assert.equal((await getPost(created.id))?.status, "publish");
    assert.equal((await getPost(created.id))?.excerpt, "Synced source excerpt");
    assert.equal((await getPostMeta(created.id)).seo_title, "Synced source SEO");

    const service = await createService({
      name: `Provider ${suffix}`,
      kind: "deepl",
      base_url: "https://example.invalid",
      api_key: "test:fx",
      active: true,
    });
    serviceId = service.id;
    globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body || "{}"));
      return new Response(JSON.stringify({ translations: body.text.map((text: string) => ({ text: `translated:${text}` })) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const machine = await translatePost(sourceId, machineLanguage.slug, service.id, author, { publish: true });
    postIds.push(machine.post_id);
    const machineTarget = (await getPost(machine.post_id))!;
    const machineRevision = await latestRevision(machine.post_id);
    assert.equal(machineTarget.status, "draft");
    assert.equal(machineTarget.title, "");
    assert.ok(machineRevision);
    assert.equal(machineRevision.title, `translated:${(await getPost(sourceId))?.title}`);

    await translatePost(sourceId, machineLanguage.slug, service.id, author, { publish: true, overwrite: true });
    assert.equal((await getPost(machine.post_id))?.status, "draft");
    assert.equal((await getPost(machine.post_id))?.title, "");
    assert.notEqual((await latestRevision(machine.post_id))?.id, machineRevision.id);

    const legacySourceId = await createPost({
      type: "post",
      title: `Legacy source ${suffix}`,
      slug: `legacy-source-${suffix}`,
      content: [],
      excerpt: "Legacy excerpt",
      status: "draft",
      lang: sourceLanguage.slug,
    }, author.id);
    postIds.push(legacySourceId);
    const legacyCreated = await createTranslation(legacySourceId, legacyLanguage.slug, author, { publish: true });
    assert.ok("id" in legacyCreated);
    assert.equal(legacyCreated.moderation, undefined);
    postIds.push(legacyCreated.id);
    assert.equal((await getPost(legacyCreated.id))?.status, "publish");
    await updatePost(legacySourceId, { excerpt: "Legacy synced excerpt" });
    await syncTranslations(legacySourceId, author);
    assert.equal((await getPost(legacyCreated.id))?.status, "publish");
    assert.equal((await getPost(legacyCreated.id))?.excerpt, "Legacy synced excerpt");
  }
  finally {
    globalThis.fetch = originalFetch;
    const db = getDb();
    for (const id of postIds.reverse()) {
      try { await hardDeletePost(id); }
      catch { /* The test may already have removed the post. */ }
    }
    if (serviceId) {
      await db.execute("DELETE FROM translation_usage WHERE service_id=$1", serviceId);
      await db.execute("DELETE FROM translation_services WHERE id=$1", serviceId);
    }
    for (const id of languageIds.reverse()) {
      try { await deleteLanguage(id); }
      catch { /* Leave an externally referenced language for manual cleanup. */ }
    }
    if (contentTypeId) await deleteContentType(contentTypeId);
    if (workflowId) await deleteWorkflow(workflowId);
    for (const id of userIds.reverse()) await db.execute("DELETE FROM users WHERE id=$1", id);
    await closeDb();
  }
});

test("hard post deletion removes bundle and field-value children in the same transaction", { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl!;
  const { getDb, closeDb, now } = await import("../lib/db");
  const { createUser, getUser } = await import("../lib/users");
  const { createPost } = await import("../lib/posts");
  const { createContentType, deleteContentType } = await import("../lib/modeling/contentTypes");
  const { setEntityBundle } = await import("../lib/modeling/entityBundles");
  const { hardDeletePost } = await import("../lib/api-posts");

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let userId = 0;
  let postId = 0;
  let contentTypeId = 0;
  try {
    await getDb().one("SELECT 1");
    userId = await createUser({
      username: `post_delete_${suffix}`,
      email: null,
      password_hash: null,
      display_name: "Post delete",
      role: "author",
    });
    const author = (await getUser(userId))!;
    const contentType = await createContentType({
      machine_name: `post_delete_${suffix}`,
      label: "Post delete",
      base_type: "post",
      entity_type: "post",
    });
    contentTypeId = contentType.id;
    postId = await createPost({ type: "post", title: "Delete me", slug: `delete-${suffix}`, content: [], status: "draft" }, author.id);
    await setEntityBundle("posts", postId, contentTypeId);
    const field = await getDb().execute(
      "INSERT INTO model_fields (content_type_id,machine_name,label,field_type,created_at) VALUES ($1,'note','Note','text',$2) RETURNING id",
      contentTypeId,
      now(),
    );
    await getDb().execute(
      "INSERT INTO model_field_values (entity_table,entity_type,entity_id,field_id,value,created_at) VALUES ('posts','post',$1,$2,'\"note\"',$3)",
      postId,
      field.id,
      now(),
    );

    await hardDeletePost(postId);
    assert.equal(await getDb().one("SELECT id FROM posts WHERE id=$1", postId), undefined);
    assert.equal(await getDb().one("SELECT entity_id FROM model_entity_bundles WHERE entity_table='posts' AND entity_id=$1", postId), undefined);
    assert.equal(await getDb().one("SELECT entity_id FROM model_field_values WHERE entity_table='posts' AND entity_id=$1", postId), undefined);
  }
  finally {
    const db = getDb();
    if (postId) {
      try { await hardDeletePost(postId); }
      catch { /* The test may already have deleted the post. */ }
    }
    if (contentTypeId) await deleteContentType(contentTypeId);
    if (userId) await db.execute("DELETE FROM users WHERE id=$1", userId);
    await closeDb();
  }
});
