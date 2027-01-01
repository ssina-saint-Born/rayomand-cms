import assert from "node:assert/strict";
import test from "node:test";
import {
  CONFIG_MANIFEST_FORMAT,
  CONFIG_MANIFEST_VERSION,
  REDACTED_VALUE,
  assertNoRawSecrets,
  buildImportPlan,
  compareManifests,
  diffManifests,
  normalizeManifest,
  normalizeStoredManifest,
  redactSecrets,
  restoreRedactedSecrets,
  validateManifestDependencies,
  type ConfigManifest,
} from "./config";

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: CONFIG_MANIFEST_FORMAT,
    version: CONFIG_MANIFEST_VERSION,
    exported_at: "2026-11-15T00:00:00.000Z",
    options: {
      default_language: "fa",
      site_title: { en: "Home", fa: "خانه" },
      gateway_settings: '{ "enabled": true, "nested": { "apiKey": "live-secret" }, "fa": "فارسی" }',
    },
    languages: [
      { name: "English", slug: "en", locale: "en_US", is_rtl: false, flag_code: "us", position: 0, active: true },
      { name: "فارسی", slug: "fa", locale: "fa_IR", is_rtl: true, flag_code: "ir", position: 1, active: true },
    ],
    language_strings: [{ language_slug: "fa", context: "admin", source: "Save", translation: "ذخیره" }],
    language_fallbacks: [{ language_slug: "fa", fallback_slug: "en", position: 0 }],
    slug_translations: [{ language_slug: "fa", kind: "taxonomy", source: "category", translation: "دسته" }],
    content_types: [{
      machine_name: "article", label: { en: "Article", fa: "مقاله" }, description: "", base_type: "post", entity_type: "post",
      workflow: "editorial", access: { view_roles: ["editor"] }, position: 0,
    }],
    fields: [{ content_type: "article", machine_name: "summary", label: { en: "Summary", fa: "خلاصه" }, description: "", field_type: "text", cardinality: 1, required: false, settings: { max_length: 200 }, position: 0 }],
    workflows: [{
      machine_name: "editorial", label: { en: "Editorial", fa: "سیر تحریریه" }, initial_state: "draft",
      states: [
        { state: "draft", label: { en: "Draft", fa: "پیش‌نویس" }, weight: 0, published: false },
        { state: "published", label: { en: "Published", fa: "منتشرشده" }, weight: 1, published: true },
      ],
      transitions: [{ from_state: "draft", to_state: "published", label: { en: "Publish", fa: "انتشار" }, weight: 0, min_role: "editor" }],
    }],
    views: [{ machine_name: "articles", label: { en: "Articles", fa: "مقاله‌ها" }, base: "posts", display: "list", query: {}, fields: [{ field: "id" }, { field: "title" }], filters: [], sorts: [], pager: { type: "full", per_page: 10 }, access: "public", published: true }],
    bundles: [],
    ...overrides,
  };
}

function emptyManifest(): Record<string, unknown> {
  return manifest({
    options: { default_language: "fa" },
    language_strings: [], language_fallbacks: [], slug_translations: [],
    content_types: [], fields: [], workflows: [], views: [], bundles: [],
  });
}

test("redaction recurses through objects, arrays, JSON strings and URLs", () => {
  const input = {
    apiKey: "raw-key",
    nested: [{ password: "raw-password" }],
    settings: '{ "gateway": { "clientSecret": "raw-secret" }, "fa": { "token": "توکن" } }',
    database_url: "postgres://operator:raw-password@db.example/noma?sslmode=require&access_token=raw-token",
    keyboard_layout: "fa",
  };
  const result = redactSecrets(input);
  assert.equal(result.value.apiKey, REDACTED_VALUE);
  assert.equal(result.value.nested[0].password, REDACTED_VALUE);
  const settings = JSON.parse(result.value.settings);
  assert.equal(settings.gateway.clientSecret, REDACTED_VALUE);
  assert.equal(settings.fa.token, REDACTED_VALUE);
  assert.match(result.value.database_url, /\[REDACTED\]@/);
  assert.match(result.value.database_url, /access_token=\[REDACTED\]/);
  assert.equal(result.value.keyboard_layout, "fa");
  assert.equal(input.apiKey, "raw-key");
  assert.ok(result.paths.includes("settings.gateway.clientSecret"));
});

test("raw imported credentials are rejected while redacted markers are accepted", () => {
  assert.throws(() => assertNoRawSecrets({ options: { smtp_password: "raw" } }), /raw credential/);
  assert.throws(() => assertNoRawSecrets({ endpoint: "https://example.test/?token=raw" }), /raw credential in a URL/);
  assert.doesNotThrow(() => assertNoRawSecrets({ options: { smtp_password: REDACTED_VALUE }, endpoint: "https://example.test/?token=%5BREDACTED%5D" }));
});

test("Basic and Bearer values are redacted, rejected and restored inside ordinary strings", () => {
  const current = {
    authorization: "Bearer live-bearer",
    note: "Authorization: Basic dXNlcjpwYXNz, retry later",
    nested: ["prefix bearer live-token suffix"],
  };
  const portable = redactSecrets(current);
  assert.equal(portable.value.authorization, REDACTED_VALUE);
  assert.equal(portable.value.note, "Authorization: Basic [REDACTED], retry later");
  assert.equal(portable.value.nested[0], "prefix bearer [REDACTED] suffix");
  assert.ok(portable.paths.includes("note"));
  assert.ok(portable.paths.includes("nested.0"));
  assert.doesNotThrow(() => assertNoRawSecrets(portable.value));
  assert.throws(() => assertNoRawSecrets(current), /raw credential/);
  assert.throws(() => assertNoRawSecrets({ header: "Authorization: Basic dXNlcjpwYXNz" }), /raw credential/);
  assert.doesNotThrow(() => assertNoRawSecrets({ header: "Authorization: Bearer [REDACTED]" }));

  const restored = restoreRedactedSecrets(current, portable.value);
  assert.deepEqual(restored.value, current);
  assert.ok(restored.preserved.includes("note"));
  assert.ok(restored.preserved.includes("nested.0"));
});

test("every URL is validated independently and userinfo requires an exact marker", () => {
  const rawFirst = "https://user:pass@one.test/path https://[REDACTED]@two.test/path";
  const rawSecond = "https://[REDACTED]@one.test/path https://user:pass@two.test/path";
  assert.throws(() => assertNoRawSecrets({ endpoint: rawFirst }), /credentials in a URL/);
  assert.throws(() => assertNoRawSecrets({ endpoint: rawSecond }), /credentials in a URL/);
  assert.throws(() => assertNoRawSecrets({ endpoint: "https://user:%5BREDACTED%5D@one.test/path" }), /credentials in a URL/);
  assert.throws(() => assertNoRawSecrets({ endpoint: "https://%255BREDACTED%255D@one.test/path" }), /credentials in a URL/);
  assert.doesNotThrow(() => assertNoRawSecrets({
    endpoint: "https://%5BREDACTED%5D@one.test/path?token=%5BREDACTED%5D https://[REDACTED]@two.test/path",
  }));

  const portable = redactSecrets({ endpoint: rawFirst }).value;
  assert.equal(portable.endpoint, "https://[REDACTED]@one.test/path https://[REDACTED]@two.test/path");
  assert.doesNotThrow(() => assertNoRawSecrets(portable));
});

test("nested redaction keys are checked while only the root summary is skipped", () => {
  assert.doesNotThrow(() => assertNoRawSecrets({
    redaction: { count: 1, paths: ["options.smtp_password"] },
    options: { smtp_password: REDACTED_VALUE },
  }));
  assert.throws(() => assertNoRawSecrets({
    options: { settings: { redaction: { password: "raw" } } },
  }), /options.settings.redaction.password/);
  assert.throws(() => assertNoRawSecrets({
    redaction: { count: 1, paths: [], password: "raw" },
  }), /manifest.redaction.password/);
});

test("URL, query, PEM and authorization markers restore only matching live values", () => {
  const current = {
    endpoint: "postgres://owner:password@db.example/site?access_token=query-secret&safe=yes",
    certificate: "prefix -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY----- suffix",
    header: "Authorization: Bearer bearer-secret",
  };
  const portable = redactSecrets(current).value;
  assert.equal(portable.endpoint, "postgres://[REDACTED]@db.example/site?access_token=[REDACTED]&safe=yes");
  assert.equal(portable.certificate, "prefix [REDACTED] suffix");
  assert.equal(portable.header, "Authorization: Bearer [REDACTED]");
  assert.doesNotThrow(() => assertNoRawSecrets(portable));

  const restored = restoreRedactedSecrets(current, portable);
  assert.deepEqual(restored.value, current);
  assert.ok(restored.preserved.includes("endpoint"));
  assert.ok(restored.preserved.includes("certificate"));
  assert.ok(restored.preserved.includes("header"));
  const encoded = restoreRedactedSecrets<Record<string, unknown>>(current, {
    endpoint: "postgres://%5BREDACTED%5D@db.example/site?access_token=%5BREDACTED%5D&safe=yes",
  });
  assert.deepEqual(encoded, { value: { endpoint: current.endpoint }, preserved: ["endpoint"] });
  assert.deepEqual(restoreRedactedSecrets<Record<string, unknown>>({}, portable), { value: {}, preserved: [] });
  assert.deepEqual(restoreRedactedSecrets<Record<string, unknown>>(current, {
    endpoint: "https://[REDACTED]@other.example/site?access_token=[REDACTED]&safe=yes",
  }), { value: {}, preserved: [] });
  assert.deepEqual(restoreRedactedSecrets<Record<string, unknown>>(
    { note: "old %5BREDACTED%5D placeholder" },
    { note: "new %5BREDACTED%5D placeholder" },
  ), { value: { note: "new %5BREDACTED%5D placeholder" }, preserved: [] });
  assert.deepEqual(restoreRedactedSecrets<Record<string, unknown>>({ note: "old" }, { note: REDACTED_VALUE }), {
    value: {}, preserved: [],
  });
  assert.deepEqual(restoreRedactedSecrets<Record<string, unknown>>(
    { endpoint: "" },
    { endpoint: "https://[REDACTED]@db.example/site" },
  ), { value: {}, preserved: [] });
});

test("JSON tuple identities keep colliding language tuples distinct in restoration and diff", () => {
  const first = { language_slug: "fa", context: "a:b", source: "c", translation: "First", token: "first-secret" };
  const second = { language_slug: "fa", context: "a", source: "b:c", translation: "Second", token: "second-secret" };
  const restored = restoreRedactedSecrets({ items: [first, second] }, {
    items: [{ ...second, token: REDACTED_VALUE }, { ...first, token: REDACTED_VALUE }],
  });
  assert.equal(restored.value.items[0].token, "second-secret");
  assert.equal(restored.value.items[1].token, "first-secret");

  const current = normalizeManifest(manifest({ language_strings: [
    { language_slug: "fa", context: "a:b", source: "c", translation: "First" },
    { language_slug: "fa", context: "a", source: "b:c", translation: "Second" },
  ] }));
  const target = normalizeManifest(manifest({ language_strings: [
    { language_slug: "fa", context: "a:b", source: "c", translation: "Changed" },
  ] }));
  const diff = diffManifests(current, target);
  const updated = diff.find((entry) => entry.kind === "updated" && entry.path.endsWith(".translation") && entry.before === "First");
  const deleted = diff.find((entry) => entry.kind === "deleted" && isLanguageTuple(entry.before, "a", "b:c"));
  assert.ok(updated);
  assert.ok(deleted);
  assert.equal(updated.path, "language_strings.fa.a%3Ab.c.translation");
  assert.equal(deleted.path, "language_strings.fa.a.b%3Ac");
});

function isLanguageTuple(value: unknown, context: string, source: string): boolean {
  return typeof value === "object" && value !== null
    && (value as Record<string, unknown>).context === context
    && (value as Record<string, unknown>).source === source;
}

test("multilingual labels and option JSON are preserved without flattening", () => {
  const raw = manifest();
  const normalized = normalizeManifest(raw);
  assert.equal(normalized.content_types[0].label, "مقاله");
  assert.deepEqual(normalized.content_types[0].labels, { en: "Article", fa: "مقاله" });
  assert.deepEqual(normalized.fields[0].labels, { en: "Summary", fa: "خلاصه" });
  assert.equal(normalized.options.site_title, JSON.stringify((raw.options as Record<string, unknown>).site_title));
  assert.equal(normalized.options.gateway_settings, (raw.options as Record<string, unknown>).gateway_settings);
  assert.equal(normalized.language_strings[0].translation, "ذخیره");
  assert.equal(normalized.slug_translations[0].translation, "دسته");
});

test("recursive diff reports locale leaves and stable machine-keyed entities", () => {
  const current = normalizeManifest(manifest()) as ConfigManifest;
  const changed = manifest();
  (changed.content_types as Array<Record<string, unknown>>)[0].label = { en: "Story", fa: "مقاله" };
  (changed.fields as Array<Record<string, unknown>>).push({ content_type: "article", machine_name: "body", label: "Body", description: "", field_type: "textarea", cardinality: 1, required: false, settings: {}, position: 1 });
  const target = normalizeManifest(changed);
  const diff = diffManifests(current, target);
  assert.ok(diff.some((entry) => entry.path === "content_types.article.labels.en" && entry.kind === "updated"));
  assert.ok(diff.some((entry) => entry.path === "fields.article.body" && entry.kind === "created"));
  const comparison = compareManifests(current, target);
  assert.ok(comparison.current.created.includes("fields.article.body"));
  assert.equal(comparison.multilingual.localizedLabels >= 3, true);
});

test("missing workflow and content-type dependencies fail before planning", () => {
  const current = normalizeManifest(emptyManifest());
  const target = normalizeManifest(manifest({ workflows: [] }));
  assert.throws(() => validateManifestDependencies(current, target, "sync"), /missing workflow/);
  const missingType = normalizeManifest(manifest({ content_types: [] }));
  assert.throws(() => validateManifestDependencies(current, missingType, "sync"), /missing content type/);
});

test("dry-run plan is dependency ordered and idempotent", () => {
  const current = normalizeManifest(emptyManifest());
  const target = normalizeManifest(manifest());
  const plan = buildImportPlan(current, target, "sync");
  const workflowOrder = plan.operations.findIndex((operation) => operation.section === "workflows");
  const typeOrder = plan.operations.findIndex((operation) => operation.section === "content_types");
  const fieldOrder = plan.operations.findIndex((operation) => operation.section === "fields");
  assert.ok(workflowOrder >= 0 && workflowOrder < typeOrder && typeOrder < fieldOrder);
  assert.deepEqual(plan.operations.find((operation) => operation.section === "content_types")?.dependsOn, ["workflows.editorial"]);
  assert.deepEqual(buildImportPlan(target, target, "sync").operations, []);
  assert.equal(plan.dryRun, true);
});

test("redacted import markers preserve live values and omit unknown secrets", () => {
  const current = { options: { gateway: '{ "apiKey": "live", "fa": "خانه" }', smtp_password: "live-password" } };
  const incoming = { options: { gateway: '{ "apiKey": "[REDACTED]", "fa": "خانه" }', smtp_password: REDACTED_VALUE, new_secret: REDACTED_VALUE } };
  const restored = restoreRedactedSecrets(current, incoming);
  assert.equal(JSON.parse(restored.value.options.gateway).apiKey, "live");
  assert.equal(restored.value.options.smtp_password, "live-password");
  assert.equal("new_secret" in restored.value.options, false);
  assert.ok(restored.preserved.includes("options.smtp_password"));
});

test("legacy unversioned snapshots normalize without losing nested fields", () => {
  const legacy = normalizeStoredManifest({
    options: { default_language: "en" },
    bundles: { article: { label: "Article", base_type: "post", entity_type: "post", workflow_id: 4, fields: [{ machine_name: "title", label: "Title", field_type: "text", cardinality: 1, required: false, settings: {}, position: 0 }] } },
    workflows: [{ id: 4, machine_name: "editorial", label: "Editorial", initial_state: "draft", states: [{ state: "draft", label: "Draft", weight: 0, published: false }], transitions: [] }],
  });
  assert.equal(legacy.format, CONFIG_MANIFEST_FORMAT);
  assert.equal(legacy.content_types[0].workflow, "editorial");
  assert.equal(legacy.fields[0].content_type, "article");
});
