import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PAGE,
  buildViewQuery,
  mergeViewDefinition,
  staticViewFields,
  validateView,
  viewAccessDecision,
  type DcView,
  type ViewBase,
  type ViewFieldDefinition,
} from "../lib/modeling/views";

function definition(overrides: Partial<DcView> = {}): DcView {
  return {
    id: 1,
    machine_name: "recent_posts",
    label: "Recent posts",
    base: "posts",
    display: "list",
    query: {},
    fields: [{ field: "id" }, { field: "title" }],
    filters: [],
    sorts: [{ field: "created_at", direction: "desc" }],
    pager: { type: "full", per_page: 10 },
    access: "public",
    published: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function catalog(base: ViewBase, custom: ViewFieldDefinition[] = []): ViewFieldDefinition[] {
  return [...staticViewFields(base), ...custom];
}

const ratingField: ViewFieldDefinition = {
  field: "field.article.rating",
  machine_name: "rating",
  content_type_machine: "article",
  label: "Rating",
  kind: "custom",
  valueType: "integer",
  multiple: true,
  content_types: ["Article"],
};

test("validation accepts native, multilingual and explicitly exposed filters", () => {
  const result = validateView({
    machine_name: "english_posts",
    label: "English posts",
    base: "posts",
    display: "grid",
    access: "public",
    published: 1,
    fields: [{ field: "title", label: "Headline" }, { field: "lang" }],
    filters: [{ field: "lang", operator: "=", value: "en", exposed: false }],
    sorts: [{ field: "published_at", direction: "desc" }],
    pager: { type: "simple", per_page: 100 },
  }, catalog("posts"));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.published, true);
    assert.equal(result.value.fields[0].label, "Headline");
    assert.equal(result.value.filters[0].exposed, false);
  }
});

test("validation rejects malformed identity, display, access, arrays and pager", () => {
  const valid = definition();
  const invalid: Array<Record<string, unknown>> = [
    { machine_name: "Bad-Name" },
    { machine_name: "x".repeat(65) },
    { label: "" },
    { display: "raw_sql" },
    { access: "anonymous" },
    { published: "yes" },
    { fields: [] },
    { fields: [{ field: "id; DROP TABLE posts" }] },
    { filters: {} },
    { sorts: [{ field: "id", direction: "sideways" }] },
    { pager: { type: "full", per_page: 101 } },
    { pager: { type: "full", per_page: 0 } },
    { query: [] },
  ];
  for (const patch of invalid) {
    const result = validateView({ ...valid, ...patch }, catalog("posts"));
    assert.equal(result.ok, false, JSON.stringify(patch));
  }
});

test("validation rejects unsafe operators, values and duplicate exposed filters", () => {
  const valid = definition();
  const cases = [
    { filters: [{ field: "title", operator: "OR 1=1", value: "x", exposed: false }] },
    { filters: [{ field: "id", operator: "contains", value: "1", exposed: false }] },
    { filters: [{ field: "status", operator: "=", exposed: false }] },
    { filters: [{ field: "status", operator: "in", value: [], exposed: false }] },
    { filters: [{ field: "id", operator: "=", value: "", exposed: false }] },
    { filters: [{ field: "created_at", operator: ">", value: "not-a-date", exposed: false }] },
    { filters: [{ field: "title", operator: "=", value: { sql: "x" }, exposed: false }] },
    { filters: [
      { field: "title", operator: "contains", value: "a", exposed: true },
      { field: "title", operator: "contains", value: "b", exposed: true },
    ] },
  ];
  for (const patch of cases) {
    assert.equal(validateView({ ...valid, ...patch }, catalog("posts")).ok, false);
  }
});

test("custom fields require a known safe field catalog entry", () => {
  const valid = {
    ...definition(),
    fields: [{ field: "field.article.rating" }],
    filters: [{ field: "field.article.rating", operator: ">", value: 3, exposed: false }],
  };
  assert.equal(validateView(valid, catalog("posts", [ratingField])).ok, true);
  assert.equal(validateView(valid, catalog("posts")).ok, false);
  assert.equal(validateView({ ...valid, fields: [{ field: "field.article.rating; DROP TABLE media" }] }, catalog("posts", [ratingField])).ok, false);
});

test("PATCH merging preserves omitted properties before whole-definition validation", () => {
  const existing = definition({
    fields: [{ field: "id" }, { field: "title" }, { field: "excerpt" }],
    access: "authenticated",
    published: false,
  });
  const merged = mergeViewDefinition(existing, { label: "Renamed" });
  assert.equal(merged.label, "Renamed");
  assert.equal(merged.base, "posts");
  assert.equal(merged.access, "authenticated");
  assert.deepEqual(merged.fields, existing.fields);
  assert.equal(validateView(merged, catalog("posts")).ok, true);

  const changedBase = mergeViewDefinition(existing, { base: "media" });
  assert.equal(changedBase.fields[0].field, "id");
  assert.equal(changedBase.fields[2].field, "excerpt");
  assert.equal(validateView(changedBase, catalog("media")).ok, false);
});

test("public queries enforce publication and ignore fixed-filter overrides", () => {
  const view = definition({
    filters: [
      { field: "lang", operator: "=", value: "en", exposed: false },
      { field: "title", operator: "contains", value: "saved", exposed: true },
    ],
  });
  const plan = buildViewQuery(view, catalog("posts"), {
    user: null,
    exposed: { lang: "fa", title: "visitor", status: "draft" },
  });
  assert.match(plan.countSql, /v\.status='publish'/);
  assert.ok(plan.countParams.includes("en"));
  assert.ok(!plan.countParams.includes("fa"));
  assert.ok(plan.countParams.includes("%visitor%"));
  assert.ok(!plan.countParams.includes("draft"));
  assert.deepEqual(plan.exposedFilters, [{ field: "title", label: "Title", operator: "contains", kind: "native" }]);
});

test("authenticated post views reserve private content for editors", () => {
  const view = definition({ access: "authenticated", published: false });
  const memberPlan = buildViewQuery(view, catalog("posts"), { user: { role: "subscriber" } });
  assert.match(memberPlan.countSql, /v\.status='publish'/);
  assert.doesNotMatch(memberPlan.countSql, /'private'/);
  const editorPlan = buildViewQuery(view, catalog("posts"), { user: { role: "editor" } });
  assert.match(editorPlan.countSql, /v\.status IN \('publish','private'\)/);
});

test("paging is bounded and IN filters use individual placeholders", () => {
  const view = definition({
    filters: [{ field: "id", operator: "in", value: [1, 2, 3], exposed: false }],
    pager: { type: "full", per_page: 100 },
  });
  const plan = buildViewQuery(view, catalog("posts"), { page: MAX_PAGE + 500 });
  assert.equal(plan.page, MAX_PAGE);
  assert.equal(plan.perPage, 100);
  assert.match(plan.selectSql, /IN \(\$\d+,\$\d+,\$\d+\)/);
  assert.ok(!plan.params.some(Array.isArray));
  assert.equal(plan.params.at(-1), (MAX_PAGE - 1) * 100);
  assert.equal(buildViewQuery(view, catalog("posts"), { page: -10 }).page, 1);
});

test("an exposed IN filter without a default does not constrain the query", () => {
  const view = definition({
    filters: [{ field: "id", operator: "in", value: [], exposed: true }],
  });
  assert.equal(validateView(view, catalog("posts")).ok, true);
  const openPlan = buildViewQuery(view, catalog("posts"), { user: null });
  assert.doesNotMatch(openPlan.selectSql, / IN \(/);
  const filteredPlan = buildViewQuery(view, catalog("posts"), { user: null, exposed: { id: "4,5" } });
  assert.match(filteredPlan.selectSql, / IN \(\$\d+,\$\d+\)/);
  assert.ok(filteredPlan.params.includes("4"));
  assert.ok(filteredPlan.params.includes("5"));
});

test("exposed empty filters still apply and malformed runtime values are rejected", () => {
  const empty = definition({
    filters: [{ field: "excerpt", operator: "empty", exposed: true }],
  });
  const emptyPlan = buildViewQuery(empty, catalog("posts"), { user: null });
  assert.match(emptyPlan.selectSql, /v\.excerpt IS NULL OR v\.excerpt=''/);

  const numeric = definition({
    filters: [{ field: "id", operator: "=", exposed: true }],
  });
  assert.throws(() => buildViewQuery(numeric, catalog("posts"), { user: null, exposed: { id: "not-a-number" } }), /not valid/);
});

test("custom field SQL is correlated and parameterized, never a raw identifier", () => {
  const view = definition({
    fields: [{ field: "field.article.rating" }],
    filters: [{ field: "field.article.rating", operator: ">", value: 3, exposed: false }],
    sorts: [{ field: "field.article.rating", direction: "desc" }],
  });
  const plan = buildViewQuery(view, catalog("posts", [ratingField]), { user: null });
  assert.match(plan.selectSql, /FROM model_field_values sv/);
  assert.match(plan.selectSql, /JOIN model_entity_bundles sb/);
  assert.match(plan.selectSql, /sf\.machine_name=\$\d+/);
  assert.match(plan.selectSql, /sct\.machine_name=\$\d+/);
  assert.match(plan.selectSql, /AS "field\.article\.rating"/);
  assert.ok(plan.params.includes("rating"));
  assert.ok(plan.params.includes("article"));
  assert.ok(plan.params.includes(3));
  assert.ok(!plan.selectSql.includes("rating; DROP"));
});

test("bundle ACLs are compiled into both result and count queries", () => {
  const view = definition();
  const entityAccess = [{ id: 4, compatible: true, access: { view_roles: ["editor"] } }];
  const anonymous = buildViewQuery(view, catalog("posts"), { user: null, entityAccess });
  assert.match(anonymous.selectSql, /FROM model_entity_bundles vb/);
  assert.match(anonymous.countSql, /FROM model_entity_bundles vb/);
  assert.match(anonymous.selectSql, /CASE vct\.id/);
  assert.match(anonymous.countSql, /CASE vct\.id/);
  assert.ok(anonymous.params.includes(4));
  assert.ok(anonymous.countParams.includes(4));
  assert.ok(anonymous.params.includes(0));
  assert.ok(anonymous.countParams.includes(0));

  const owner = buildViewQuery(view, catalog("posts"), {
    user: { id: 42, role: "author" },
    entityAccess: [{ id: 4, compatible: true, access: { owner_view: true } }],
  });
  assert.match(owner.selectSql, /v\.author_id\s*=\s*\$\d+/);
  assert.match(owner.countSql, /v\.author_id\s*=\s*\$\d+/);
  assert.ok(owner.params.includes(42));
  assert.ok(owner.countParams.includes(42));

  const malformed = buildViewQuery(view, catalog("posts"), {
    user: { id: 42, role: "author" },
    entityAccess: [{ id: 4, compatible: true, access: { view_roles: "editor" } }],
  });
  assert.match(malformed.selectSql, /THEN FALSE/);
  assert.match(malformed.countSql, /THEN FALSE/);
});

test("custom field ACLs mask values and constrain filters and sorts", () => {
  const restricted: ViewFieldDefinition = {
    ...ratingField,
    access: { view_roles: ["editor"], owner_view: false },
  };
  const view = definition({
    fields: [{ field: "id" }, { field: restricted.field }],
    filters: [{ field: restricted.field, operator: ">", value: 3, exposed: false }],
    sorts: [{ field: restricted.field, direction: "desc" }],
  });
  const member = buildViewQuery(view, catalog("posts", [restricted]), { user: { id: 42, role: "author" } });
  assert.match(member.selectSql, /CASE WHEN .* THEN \(SELECT CASE WHEN COUNT/);
  assert.match(member.selectSql, /ELSE NULL END\) AS "field\.article\.rating"/);
  assert.match(member.countSql, /AND EXISTS \(SELECT 1 FROM model_field_values/);
  assert.ok(member.params.filter((value) => value === 3).length >= 1);
  assert.ok(member.countParams.includes(3));

  const ownerOnly: ViewFieldDefinition = { ...ratingField, access: { owner_view: true } };
  const ownerView = definition({ fields: [{ field: ownerOnly.field }] });
  const owner = buildViewQuery(ownerView, catalog("posts", [ownerOnly]), { user: { id: 42, role: "author" } });
  assert.match(owner.selectSql, /v\.author_id\s*=\s*\$\d+/);
  assert.ok(owner.params.includes(42));
  const anonymous = buildViewQuery(ownerView, catalog("posts", [ownerOnly]), { user: null });
  assert.match(anonymous.selectSql, /ELSE NULL END/);
  assert.ok(!anonymous.params.includes(42));
});

test("ambiguous custom fields require qualified tags", () => {
  const article: ViewFieldDefinition = { ...ratingField, field: "field.article.rating" };
  const review: ViewFieldDefinition = { ...ratingField, field: "field.review.rating", content_type_machine: "review" };
  const fields = catalog("posts", [article, review]);
  const ambiguous = definition({ fields: [{ field: "field.rating" }] });
  assert.equal(validateView(ambiguous, fields).ok, false);
  const qualified = definition({ fields: [{ field: "field.review.rating" }] });
  const plan = buildViewQuery(qualified, fields, { user: null });
  assert.match(plan.selectSql, /AS "field\.review\.rating"/);
  assert.ok(plan.params.includes("review"));
});

test("relationships use only static safe joins and public media stays public", () => {
  const view = definition({
    fields: [
      { field: "author.display_name" },
      { field: "featured_media.title" },
      { field: "bundle.label" },
    ],
  });
  const plan = buildViewQuery(view, catalog("posts"), { user: null });
  assert.match(plan.selectSql, /LEFT JOIN users rel_author/);
  assert.match(plan.selectSql, /LEFT JOIN media rel_featured_media/);
  assert.match(plan.selectSql, /rel_featured_media\.visibility='public'/);
  assert.match(plan.selectSql, /LEFT JOIN model_content_types rel_bundle_type/);
  assert.ok(!plan.selectSql.includes("rel_author.email"));
});

test("media publication and role rules differ for public and authenticated views", () => {
  const media = definition({ base: "media", fields: [{ field: "id" }, { field: "title" }], sorts: [] });
  const publicPlan = buildViewQuery(media, catalog("media"), { user: null });
  assert.match(publicPlan.countSql, /v\.visibility='public'/);

  const memberPlan = buildViewQuery({ ...media, access: "authenticated" }, catalog("media"), { user: { id: 12, role: "subscriber" } });
  assert.match(memberPlan.countSql, /v\.visibility='public' OR/);
  assert.match(memberPlan.countSql, /v\.uploaded_by=\$\d+/);
  assert.match(memberPlan.countSql, /v\.access_role/);
  assert.ok(memberPlan.countParams.includes(12));
  assert.ok(memberPlan.countParams.includes(1));

  const ownerPlan = buildViewQuery({ ...media, access: "authenticated" }, catalog("media"), { user: { id: 12, role: "customer" } });
  assert.match(ownerPlan.countSql, /v\.uploaded_by=\$\d+/);
  assert.ok(ownerPlan.countParams.includes(12));
});

test("access decisions protect editor, member and unpublished public views", () => {
  assert.equal(viewAccessDecision(definition({ access: "editor" }), null)?.status, 401);
  assert.equal(viewAccessDecision(definition({ access: "editor" }), { role: "author" })?.status, 403);
  assert.equal(viewAccessDecision(definition({ access: "editor" }), { role: "editor" }), null);
  assert.equal(viewAccessDecision(definition({ access: "authenticated" }), null)?.status, 401);
  assert.equal(viewAccessDecision(definition({ access: "authenticated" }), { role: "customer" }), null);
  assert.equal(viewAccessDecision(definition({ published: false }), null)?.status, 404);
  assert.equal(viewAccessDecision(definition(), null), null);
  assert.throws(() => buildViewQuery(definition({ access: "editor" }), catalog("posts")), /Unauthorized/);
});

test("selected labels and machine names never become SQL", () => {
  const view = definition({
    label: "label'); DROP TABLE posts; --",
    fields: [{ field: "title", label: "column\"; DROP TABLE users; --" }],
  });
  const plan = buildViewQuery(view, catalog("posts"), { user: null });
  assert.ok(!plan.selectSql.includes("DROP TABLE"));
  assert.ok(!plan.countSql.includes("DROP TABLE"));
  assert.equal(plan.columns[0].label, "column\"; DROP TABLE users; --");
});
