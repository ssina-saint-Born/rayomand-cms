import assert from "node:assert/strict";
import test from "node:test";
import {
  CONFIG_MANIFEST_FORMAT,
  CONFIG_MANIFEST_VERSION,
  REDACTED_VALUE,
  ConfigValidationError,
  assertNoRawSecrets,
  buildImportPlan,
  compareManifests,
  diffManifests,
  materializeLabelTranslations,
  normalizeManifest,
  normalizeStoredManifest,
  redactManifest,
  restoreRedactedSecrets,
  summarizeManifest,
  validateManifestDependencies,
  type ConfigManifest,
} from "../lib/modeling/config";
import { configFileRequest } from "../components/admin/modeling/ConfigAdmin";
import {
  CACHE_MAX_AGE,
  cacheContextTags,
  cachePolicy,
  configCacheContext,
  entityCacheContext,
} from "../lib/cache";

function fixture(): ConfigManifest {
  return normalizeManifest({
    format: CONFIG_MANIFEST_FORMAT,
    version: CONFIG_MANIFEST_VERSION,
    exported_at: "2026-11-28T00:00:00.000Z",
    options: {
      default_language: "en",
      site_title: "Example",
      access_messengers: JSON.stringify({ bale_api_token: "live-token", bale_bot_id: "123" }),
      smtp_password: "live-password",
    },
    languages: [
      { name: "English", slug: "en", locale: "en_US", is_rtl: false, flag_code: "us", position: 0, active: true },
      { name: "فارسی", slug: "fa", locale: "fa_IR", is_rtl: true, flag_code: "ir", position: 1, active: true },
    ],
    language_strings: [
      { language_slug: "fa", context: "modeling.content_type.article", source: "label", translation: "مقاله" },
      { language_slug: "fa", context: "greeting", source: "Hello", translation: "سلام" },
    ],
    language_fallbacks: [{ language_slug: "fa", fallback_slug: "en", position: 0 }],
    slug_translations: [{ language_slug: "fa", kind: "route", source: "topics", translation: "موضوعات" }],
    content_types: [{
      machine_name: "article",
      label: "Article",
      labels: { fa: "مقاله" },
      description: "Native articles",
      base_type: "post",
      entity_type: "post",
      workflow: "editorial",
      access: { view: ["editor"] },
      position: 0,
    }],
    fields: [{
      content_type: "article",
      machine_name: "title",
      label: "Title",
      labels: { fa: "عنوان" },
      description: "",
      field_type: "text",
      cardinality: 1,
      required: true,
      settings: { max_length: 120 },
      access: { edit: ["editor"] },
      position: 0,
    }],
    workflows: [{
      machine_name: "editorial",
      label: "Editorial",
      labels: { fa: "سیر تحریریه" },
      initial_state: "draft",
      states: [
        { state: "draft", label: "Draft", weight: 0, published: false },
        { state: "published", label: "Published", weight: 1, published: true },
      ],
      transitions: [{ from_state: "draft", to_state: "published", label: "Publish", weight: 0, min_role: "editor" }],
    }],
    views: [],
    bundles: [{ entity_table: "posts", entity_id: 1, entity_type: "post", content_type: "article" }],
  });
}

function cloneManifest(manifest: ConfigManifest): ConfigManifest {
  return structuredClone(manifest);
}

test("native manifests are versioned, canonical, validated and summarize multilingual data", () => {
  const manifest = fixture();
  assert.equal(manifest.format, CONFIG_MANIFEST_FORMAT);
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.content_types[0].labels, { fa: "مقاله" });
  assert.deepEqual(manifest.fields[0].settings.access, { edit: ["editor"] });
  assert.equal(manifest.language_fallbacks[0].fallback_slug, "en");
  assert.deepEqual(summarizeManifest(manifest), {
    options: 4,
    languages: 2,
    translations: 2,
    fallbacks: 1,
    slugTranslations: 1,
    contentTypes: 1,
    fields: 1,
    workflows: 1,
    states: 2,
    transitions: 1,
    views: 0,
    bundles: 1,
    localizedLabels: 3,
    redacted: 0,
  });
  validateManifestDependencies(manifest, manifest, "sync");

  const reordered = cloneManifest(manifest);
  reordered.content_types.reverse();
  reordered.languages.reverse();
  assert.deepEqual(normalizeManifest(reordered), manifest);
});

test("legacy snapshots upgrade nested bundles, local field ids and workflow ids", () => {
  const manifest = normalizeStoredManifest({
    options: { site_title: "Old site" },
    bundles: {
      article: {
        id: 9,
        machine_name: "article",
        label: "Article",
        description: "",
        base_type: "post",
        entity_type: "post",
        workflow_id: 4,
        access: {},
        position: 0,
        created_at: "2026-01-01T00:00:00.000Z",
        fields: [{
          id: 12,
          content_type_id: 9,
          machine_name: "title",
          label: "Title",
          description: "",
          field_type: "text",
          cardinality: 1,
          required: 1,
          settings: {},
          position: 0,
          created_at: "2026-01-01T00:00:00.000Z",
        }],
      },
    },
    workflows: [{
      id: 4,
      machine_name: "editorial",
      label: "Editorial",
      initial_state: "draft",
      states: [{ id: 2, workflow_id: 4, state: "draft", label: "Draft", weight: 0, published: 0 }],
      transitions: [],
    }],
  });
  assert.equal(manifest.content_types[0].workflow, "editorial");
  assert.equal(manifest.fields[0].content_type, "article");
  assert.equal(manifest.fields[0].required, true);
  assert.equal("id" in manifest.fields[0], false);
});

test("validation rejects unsupported versions, duplicate identities, bad cardinality and unsafe JSON keys", () => {
  const manifest = fixture();
  assert.throws(() => normalizeManifest({ ...manifest, version: 2 }), ConfigValidationError);
  const duplicate = cloneManifest(manifest);
  duplicate.content_types.push(structuredClone(duplicate.content_types[0]));
  assert.throws(() => normalizeManifest(duplicate), /duplicate/i);
  const cardinality = cloneManifest(manifest);
  cardinality.fields[0].cardinality = 1.5;
  assert.throws(() => normalizeManifest(cardinality), /cardinality/i);
  const unsafe = cloneManifest(manifest);
  unsafe.fields[0].settings = JSON.parse('{"nested":{"__proto__":{"polluted":true}}}');
  assert.throws(() => normalizeManifest(unsafe), /unsafe/i);
  assert.throws(() => normalizeManifest({ ...manifest, exported_at: "not-a-date" }), /exported_at/i);
});

test("dependency validation catches missing workflows, content types, languages and self fallbacks", () => {
  const current = fixture();
  const target = cloneManifest(current);
  target.content_types[0].workflow = "missing";
  assert.throws(() => validateManifestDependencies(current, target, "merge"), /missing workflow/i);
  target.content_types[0].workflow = "editorial";
  target.fields[0].content_type = "missing";
  assert.throws(() => validateManifestDependencies(current, target, "merge"), /missing content type/i);
  target.fields[0].content_type = "article";
  target.language_fallbacks[0] = { language_slug: "fa", fallback_slug: "fa", position: 0 };
  assert.throws(() => validateManifestDependencies(current, target, "merge"), /invalid fallback/i);
  target.language_fallbacks[0] = { language_slug: "fa", fallback_slug: "en", position: 0 };
  target.language_strings[0].language_slug = "de";
  assert.throws(() => validateManifestDependencies(current, target, "merge"), /missing language/i);
});

test("secret redaction is recursive, rejects raw imports and restores only live destination secrets", () => {
  const live = fixture();
  const portable = redactManifest(live);
  assert.equal(portable.options.smtp_password, REDACTED_VALUE);
  assert.equal(JSON.parse(portable.options.access_messengers).bale_api_token, REDACTED_VALUE);
  assert.equal(JSON.parse(portable.options.access_messengers).bale_bot_id, "123");
  assert.ok(portable.redaction && portable.redaction.count >= 2);
  assert.doesNotMatch(JSON.stringify(portable), /live-token|live-password/);
  assert.doesNotThrow(() => assertNoRawSecrets(portable));
  assert.throws(() => assertNoRawSecrets(live), /raw credential/i);

  const restored = restoreRedactedSecrets(live, portable).value;
  assert.equal(restored.options.smtp_password, "live-password");
  assert.equal(JSON.parse(restored.options.access_messengers).bale_api_token, "live-token");

  const empty = cloneManifest(live);
  empty.options.smtp_password = "";
  const withoutSecret = restoreRedactedSecrets(empty, portable).value;
  assert.equal(Object.hasOwn(withoutSecret.options, "smtp_password"), false);
});

test("URL credentials, private keys and secret query parameters are redacted", () => {
  const manifest = fixture();
  manifest.options.database_url = "postgres://owner:password@db.example/site";
  manifest.options.telegram_custom = "https://example.test/hook?api_key=abc&safe=yes";
  manifest.options.tls_material = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
  const portable = redactManifest(manifest);
  assert.doesNotMatch(portable.options.database_url, /owner:password@/);
  assert.doesNotMatch(portable.options.telegram_custom, /api_key=abc/);
  assert.match(portable.options.telegram_custom, /safe=yes/);
  assert.equal(portable.options.tls_material, REDACTED_VALUE);
});

test("configuration Views qualify colliding fields and retain unambiguous aliases", () => {
  const manifest = fixture();
  manifest.fields.push({
    content_type: "article", machine_name: "rating", label: "Article rating", description: "", field_type: "integer",
    cardinality: 1, required: false, settings: {}, access: {}, position: 1,
  });
  manifest.content_types.push({
    machine_name: "review", label: "Review", description: "", base_type: "post", entity_type: "post",
    workflow: null, access: {}, position: 1,
  });
  manifest.fields.push({
    content_type: "review", machine_name: "rating", label: "Review rating", description: "", field_type: "integer",
    cardinality: 1, required: false, settings: {}, access: { view_roles: ["editor"] }, position: 1,
  });
  manifest.bundles.push({ entity_table: "posts", entity_id: 2, entity_type: "post", content_type: "review" });
  manifest.views = [{
    machine_name: "ratings", label: "Ratings", base: "posts", display: "list", query: {},
    fields: [{ field: "field.article.rating" }, { field: "field.review.rating" }], filters: [], sorts: [],
    pager: { type: "full", per_page: 10 }, access: "public", published: true,
  }];
  const normalized = normalizeManifest(manifest);
  assert.equal(normalized.views[0].fields.length, 2);
  assert.deepEqual(normalized.fields.find((field) => field.content_type === "review")?.access, { view_roles: ["editor"] });
  validateManifestDependencies(fixture(), normalized, "merge");

  const ambiguous = cloneManifest(normalized);
  ambiguous.views[0].fields = [{ field: "field.rating" }];
  assert.throws(() => normalizeManifest(ambiguous), ConfigValidationError);

  const unique = cloneManifest(manifest);
  unique.fields = unique.fields.filter((field) => field.content_type !== "review");
  unique.views[0].fields = [{ field: "field.rating" }];
  assert.equal(normalizeManifest(unique).views[0].fields[0].field, "field.rating");
});

test("invalid configuration View bases fail with controlled validation errors", () => {
  const manifest = fixture();
  manifest.views = [{
    machine_name: "invalid_base", label: "Invalid", base: "raw_sql" as "posts", display: "list", query: {},
    fields: [{ field: "id" }], filters: [], sorts: [], pager: { type: "full", per_page: 10 },
    access: "public", published: true,
  }];
  assert.throws(() => normalizeManifest(manifest), (error: unknown) => {
    assert.ok(error instanceof ConfigValidationError);
    assert.match(error.message, /views\.0\.base is unsupported/);
    return true;
  });
});

test("secret handling covers adjacent URLs, headers, incomplete PEM and exact marker positions", () => {
  const live = fixture();
  live.options.connections = "postgres://one:first@db.example/onehttps://two:second@db.example/two";
  live.options.authorization = "Basic abc123, Bearer xyz789";
  live.options.incomplete_key = "prefix -----BEGIN RSA PRIVATE KEY-----\nabc";
  const portable = redactManifest(live);
  assert.doesNotMatch(portable.options.connections, /first|second/);
  assert.doesNotMatch(portable.options.authorization, /abc123|xyz789/);
  assert.doesNotMatch(portable.options.incomplete_key, /abc/);
  assert.doesNotThrow(() => assertNoRawSecrets(portable));
  assert.equal(restoreRedactedSecrets(live, portable).value.options.connections, live.options.connections);
  assert.equal(restoreRedactedSecrets(live, portable).value.options.authorization, live.options.authorization);
  assert.equal(restoreRedactedSecrets(live, portable).value.options.incomplete_key, live.options.incomplete_key);

  const moved = cloneManifest(portable);
  moved.options.telegram_custom = moved.options.smtp_password;
  moved.options.smtp_password = "";
  const restored = restoreRedactedSecrets(live, moved).value;
  assert.equal(restored.options.smtp_password, "");
  assert.equal(restored.options.telegram_custom, undefined);

  assert.doesNotThrow(() => assertNoRawSecrets({ redaction: { count: 1, paths: ["smtp_password"] } }));
  assert.throws(() => assertNoRawSecrets({ options: { redaction: { password: "raw" } } }), /raw credential/i);
});

test("diff display identities stay collision-free for dotted translation components", () => {
  const before = fixture();
  before.language_strings = [
    { language_slug: "fa", context: "a", source: "b.c", translation: "First" },
    { language_slug: "fa", context: "a.b", source: "c", translation: "Second" },
  ];
  const after = cloneManifest(before);
  after.language_strings[0].translation = "One";
  after.language_strings[1].translation = "Two";
  const paths = diffManifests(before, after).map((entry) => entry.path);
  assert.ok(paths.includes("language_strings.fa.a.b%2Ec.translation"));
  assert.ok(paths.includes("language_strings.fa.a%2Eb.c.translation"));
});

test("recursive diff is key-order independent and descends into JSON options and translations", () => {
  const before = fixture();
  const after = cloneManifest(before);
  after.options.site_title = "Changed";
  after.options.access_messengers = JSON.stringify({ safe: "yes", bale_bot_id: "456", bale_api_token: "live-token" });
  after.fields[0].settings.max_length = 240;
  // Normalized manifests sort their rows, so select by identity instead of by index.
  after.language_strings.find((row) => row.context === "greeting")!.translation = "درود";
  after.content_types[0].description = "Updated description";
  const diff = diffManifests(before, after);
  assert.ok(diff.some((entry) => entry.path === "options.site_title" && entry.kind === "updated"));
  assert.ok(diff.some((entry) => entry.path.endsWith("bale_bot_id")));
  assert.ok(diff.some((entry) => entry.path === "fields.article.title.settings.max_length"));
  assert.ok(diff.some((entry) => entry.path.includes("greeting") && entry.path.endsWith("translation")));
  assert.ok(!diff.some((entry) => entry.path.endsWith("bale_api_token")));
  assert.equal(diffManifests(before, structuredClone(before)).length, 0);

  const comparison = compareManifests(before, after);
  assert.ok(comparison.current.updated.includes("options.site_title"));
  assert.equal(comparison.multilingual.languages, 2);
  assert.equal(comparison.multilingual.translations, 2);
});

test("localized labels round-trip through language_strings without losing generic translations", () => {
  const manifest = fixture();
  const materialized = materializeLabelTranslations(manifest);
  assert.ok(materialized.language_strings.some((row) => row.context === "modeling.field.article.title" && row.translation === "عنوان"));
  assert.ok(materialized.language_strings.some((row) => row.context === "modeling.workflow.editorial" && row.translation === "سیر تحریریه"));
  assert.ok(materialized.language_strings.some((row) => row.context === "greeting" && row.translation === "سلام"));
});

test("file previews use the selected import or sync endpoint with a dry run", () => {
  const manifest = fixture();
  for (const mode of ["merge", "sync"] as const) {
    const preview = configFileRequest(mode, manifest, true);
    assert.equal(preview.url, `/api/modeling/config/${mode === "sync" ? "sync" : "import"}`);
    assert.equal(preview.init.method, "POST");
    assert.deepEqual(preview.init.headers, { "content-type": "application/json" });
    assert.deepEqual(JSON.parse(preview.init.body), { manifest, mode, dryRun: true });

    const apply = configFileRequest(mode, manifest, false);
    assert.equal(apply.url, preview.url);
    assert.deepEqual(JSON.parse(apply.init.body), { manifest, mode });
  }
});

test("sync plans create dependencies before consumers and delete children before parents", () => {
  const current = fixture();
  const target = cloneManifest(current);
  target.workflows.push({
    machine_name: "review", label: "Review", initial_state: "draft",
    states: [{ state: "draft", label: "Draft", weight: 0, published: false }], transitions: [],
  });
  target.content_types.push({
    machine_name: "review", label: "Review", description: "", base_type: "custom", entity_type: "custom",
    workflow: "review", access: {}, position: 1,
  });
  target.fields.push({
    content_type: "review", machine_name: "score", label: "Score", description: "", field_type: "integer",
    cardinality: 1, required: false, settings: { access: {} }, access: {}, position: 0,
  });
  const createPlan = buildImportPlan(current, target, "sync");
  const workflowOrder = createPlan.operations.findIndex((operation) => operation.section === "workflows" && operation.key === "review");
  const typeOrder = createPlan.operations.findIndex((operation) => operation.section === "content_types" && operation.key === "review");
  const fieldOrder = createPlan.operations.findIndex((operation) => operation.section === "fields" && operation.key === "review.score");
  assert.ok(workflowOrder >= 0 && workflowOrder < typeOrder && typeOrder < fieldOrder);
  assert.deepEqual(createPlan.operations[typeOrder].dependsOn, ["workflows.review"]);
  assert.deepEqual(createPlan.operations[fieldOrder].dependsOn, ["content_types.review"]);

  const removalTarget = cloneManifest(current);
  removalTarget.workflows.push({
    machine_name: "obsolete", label: "Obsolete", initial_state: "draft",
    states: [{ state: "draft", label: "Draft", weight: 0, published: false }], transitions: [],
  });
  removalTarget.content_types.push({
    machine_name: "legacy", label: "Legacy", description: "", base_type: "custom", entity_type: "custom",
    workflow: "obsolete", access: {}, position: 2,
  });
  removalTarget.fields.push({
    content_type: "article", machine_name: "legacy_field", label: "Legacy", description: "", field_type: "text",
    cardinality: 1, required: false, settings: { access: {} }, access: {}, position: 1,
  });
  const withExtras = normalizeManifest(removalTarget);
  const deletePlan = buildImportPlan(withExtras, current, "sync");
  const fieldDelete = deletePlan.operations.findIndex((operation) => operation.section === "fields" && operation.action === "delete");
  const typeDelete = deletePlan.operations.findIndex((operation) => operation.section === "content_types" && operation.action === "delete");
  const workflowDelete = deletePlan.operations.findIndex((operation) => operation.section === "workflows" && operation.action === "delete");
  assert.ok(fieldDelete >= 0 && fieldDelete < typeDelete && typeDelete < workflowDelete);
});

test("merge retains omitted entries while sync preserves languages and target-only translations", () => {
  const current = fixture();
  current.language_strings.push({ language_slug: "fa", context: "local-only", source: "Local", translation: "محلی" });
  const target = cloneManifest(current);
  target.language_strings = target.language_strings.filter((row) => row.context !== "local-only");
  target.fields = [];
  const merge = buildImportPlan(current, target, "merge");
  assert.ok(!merge.operations.some((operation) => operation.action === "delete"));
  assert.ok(merge.warnings.length > 0);

  const sync = buildImportPlan(current, target, "sync");
  assert.ok(!sync.operations.some((operation) => operation.section === "language_strings" && operation.action === "delete" && operation.key.includes("local-only")));
  assert.ok(sync.operations.some((operation) => operation.section === "language_strings" && operation.action === "preserve" && operation.key.includes("local-only")));

  const noLanguages = cloneManifest(current);
  noLanguages.languages = noLanguages.languages.filter((language) => language.slug !== "fa");
  noLanguages.language_strings = noLanguages.language_strings.filter((row) => row.language_slug !== "fa");
  noLanguages.language_fallbacks = [];
  noLanguages.slug_translations = [];
  noLanguages.content_types[0].labels = undefined;
  noLanguages.fields[0].labels = undefined;
  noLanguages.workflows[0].labels = undefined;
  assert.throws(() => validateManifestDependencies(current, noLanguages, "sync"), /cannot remove language/i);
});

test("public config cache policy is bounded, tagged and private admin reads are never stored", () => {
  const context = configCacheContext("fa", "modeling");
  const policy = cachePolicy({ ...context, config: "modeling", visibility: "public" });
  assert.equal(policy.maxAge, CACHE_MAX_AGE.config);
  assert.equal(policy.staleWhileRevalidate, 30);
  assert.deepEqual(policy.tags, [
    "cms:v1:locale:fa",
    "cms:v1:config",
    "cms:v1:config:modeling",
    "cms:v1:config:fa:modeling",
  ]);
  assert.match(policy.cacheControl, /max-age=60/);

  const admin = cachePolicy({ config: "modeling", locale: "fa", visibility: "private" });
  assert.equal(admin.maxAge, 0);
  assert.equal(admin.staleWhileRevalidate, 0);
  assert.equal(admin.cacheControl, "private, no-store");
  assert.ok(admin.tags.includes("cms:v1:config:fa:modeling"));
});

test("cache tags encode segments, deduplicate and reject incomplete or invalid contexts", () => {
  const tags = cacheContextTags({
    locale: "fa IR",
    entityType: "post",
    entityId: 7,
    config: "modeling",
    view: 7,
    layout: 7,
  });
  assert.ok(tags.includes("cms:v1:locale:fa%20IR"));
  assert.equal(new Set(tags).size, tags.length);
  assert.equal(cachePolicy({ config: "modeling", entityType: "post", locale: "en", view: 1 }).maxAge, 60);
  assert.throws(() => entityCacheContext("en", "post", 0), /entity id/i);
  assert.throws(() => cacheContextTags({ entityId: 1 }), /entity type/i);
  assert.throws(() => cacheContextTags({ view: 1 }), /locale/i);
  assert.throws(() => configCacheContext("en\n", "modeling"), /locale/i);
});
