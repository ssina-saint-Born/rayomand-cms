import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { canViewEntity, parseAccessRules } from "../lib/modeling/access";
import { resolveBundleEntityType } from "../lib/modeling/entityTypes";
import { compilePostViewAccessPredicate } from "../lib/posts";
import { ROLE_RANK, type User } from "../lib/types";

const nativeRequire = createRequire(import.meta.url);

function user(id: number, role: User["role"]): User {
  return {
    id, role, username: `user-${id}`, email: null, display_name: `User ${id}`,
    bio: "", created_at: "2026-01-01T00:00:00.000Z",
  };
}

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

function exportedFunction(text: string, name: string): string {
  const start = text.indexOf(`export async function ${name}`);
  assert.notEqual(start, -1, `missing exported function ${name}`);
  const end = text.indexOf("\nexport ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

// Execute the real TypeScript module with storage replaced, so SQL shape and
// pagination can be checked without initializing or connecting to a database.
function loadModule(path: string, mocks: Record<string, unknown>): any {
  const filename = fileURLToPath(new URL(path, import.meta.url));
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      fileName: filename,
    },
  }).outputText;
  const module = { exports: {} as any };
  const localRequire = (id: string) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    if (id.startsWith("node:")) return nativeRequire(id);
    throw new Error(`Unmocked import ${id} in ${path}`);
  };
  new Function("require", "module", "exports", "__filename", "__dirname", compiled)(
    localRequire, module, module.exports, filename, filename.slice(0, filename.lastIndexOf("/")),
  );
  return module.exports;
}

function accessContext(access: unknown, ownerUserId: number | null = null, bundleMismatch = false): any {
  return {
    contentType: access === undefined ? null : { access },
    ownerUserId,
    bundleMismatch,
  };
}

function compileOne(
  access: unknown,
  viewer: User | null,
  patch: { entity_type?: string; base_type?: "post" | "page" | "custom" } = {},
): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const sql = compilePostViewAccessPredicate([{
    id: 17, access, entity_type: patch.entity_type ?? "post", base_type: patch.base_type ?? "post",
  }], viewer, params);
  return { sql, params };
}

test("post detail policy keeps legacy reads and fails closed for restricted, malformed, or mismatched bundles", () => {
  const author = user(1, "author");
  const contributor = user(2, "contributor");
  const editor = user(3, "editor");

  assert.equal(canViewEntity(null, accessContext(undefined)), true);
  assert.equal(canViewEntity(null, accessContext({})), true);
  assert.equal(canViewEntity(null, accessContext({ view_roles: ["author"] })), false);
  assert.equal(canViewEntity(author, accessContext({ view_roles: ["contributor"] })), true);
  assert.equal(canViewEntity(contributor, accessContext({ view_roles: ["author"] })), false);
  assert.equal(canViewEntity(contributor, accessContext({ owner_view: true }, contributor.id)), true);
  assert.equal(canViewEntity(contributor, accessContext({ edit_roles: ["editor"] }, contributor.id)), true);
  assert.equal(canViewEntity(contributor, accessContext({ owner_view: false }, contributor.id)), false);
  assert.equal(canViewEntity(editor, accessContext({ owner_view: false })), true);
  assert.equal(canViewEntity(contributor, accessContext("{bad")), false);
  assert.equal(canViewEntity(editor, accessContext("{bad")), false);
  assert.equal(canViewEntity(editor, accessContext({ view_roles: "author" })), false);
  assert.equal(canViewEntity(editor, accessContext({}, null, true)), false);
});

test("compiled post ACLs parameterize roles and owners while preserving legacy and manager decisions", () => {
  const author = user(1, "author");
  const contributor = user(2, "contributor");
  const editor = user(3, "editor");

  const legacy = compileOne({}, null);
  assert.match(legacy.sql, /WHEN \$1 THEN TRUE/);
  assert.deepEqual(legacy.params, [17]);

  const anonymous = compileOne({ view_roles: ["author"] }, null);
  assert.match(anonymous.sql, /WHEN \$1 THEN \(\(\$2::integer >= \$3::integer\)\)/);
  assert.deepEqual(anonymous.params, [17, 0, ROLE_RANK.author]);

  const entitled = compileOne({ view_roles: ["author"] }, author);
  assert.match(entitled.sql, /OR \(p\.author_id=\$4\)/);
  assert.deepEqual(entitled.params, [17, ROLE_RANK.author, ROLE_RANK.author, author.id]);

  const owner = compileOne({ view_roles: ["author"] }, contributor);
  assert.deepEqual(owner.params, [17, ROLE_RANK.contributor, ROLE_RANK.author, contributor.id]);

  const noOwner = compileOne({ view_roles: ["author"], owner_view: false }, author);
  assert.doesNotMatch(noOwner.sql, /p\.author_id=/);
  assert.deepEqual(noOwner.params, [17, ROLE_RANK.author, ROLE_RANK.author]);

  const ownerOnly = compileOne({ owner_view: true }, contributor);
  assert.match(ownerOnly.sql, /WHEN \$1 THEN \(\(p\.author_id=\$2\)\)/);
  assert.deepEqual(ownerOnly.params, [17, contributor.id]);

  const manager = compileOne({ view_roles: ["author"] }, editor);
  assert.match(manager.sql, /WHEN \$1 THEN TRUE/);
  assert.deepEqual(manager.params, [17]);
});

test("compiled post ACLs deny missing, incompatible, and malformed bundle policies", () => {
  for (const viewer of [null, user(3, "editor")]) {
    const malformed = compileOne("{bad", viewer);
    assert.match(malformed.sql, /WHEN \$1 THEN FALSE/);
    assert.doesNotMatch(malformed.sql, /\{bad/);
    assert.deepEqual(malformed.params, [17]);

    const incompatible = compileOne({}, viewer, { entity_type: "product", base_type: "custom" });
    assert.match(incompatible.sql, /WHEN \$1 THEN FALSE/);
    assert.deepEqual(incompatible.params, [17]);
  }

  const params: unknown[] = [];
  const sql = compilePostViewAccessPredicate([], null, params);
  assert.match(sql, /NOT EXISTS/);
  assert.match(sql, /pb\.entity_table='posts' AND pb\.entity_id=p\.id/);
  assert.match(sql, /pct\.id IS NULL OR NOT \(FALSE\)/);
  assert.deepEqual(params, []);
});

test("compiled post ACL placeholders follow existing query parameters", () => {
  const params: unknown[] = ["post", "publish"];
  const sql = compilePostViewAccessPredicate([{
    id: 17, access: { view_roles: ["author"] }, entity_type: "post", base_type: "post",
  }], null, params);
  assert.match(sql, /WHEN \$3 THEN \(\(\$4::integer >= \$5::integer\)\)/);
  assert.deepEqual(params, ["post", "publish", 17, 0, ROLE_RANK.author]);
});

function postsHarness(contentTypes: Array<Record<string, unknown>> = []): any {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    async execute(sql: string, ...params: unknown[]) {
      queries.push({ sql, params });
      return { id: 0, changes: 0 };
    },
    async one(sql: string, ...params: unknown[]) {
      queries.push({ sql, params });
      if (sql.includes("COUNT(*)")) return { c: 7 };
      return undefined;
    },
    async many(sql: string, ...params: unknown[]) {
      queries.push({ sql, params });
      if (sql.includes("FROM model_content_types")) return contentTypes;
      if (sql.includes("SELECT p.* FROM posts p")) return [];
      if (sql.includes("UPDATE posts SET status='publish'") && sql.includes("RETURNING id,type")) return [];
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const posts = loadModule("../lib/posts.ts", {
    "./db": { getDb: () => db, now: () => "2026-01-01T00:00:00.000Z", withTransaction: async (work: () => Promise<unknown>) => work() },
    "./format": { slugify: (value: string) => value },
    "./media": { getMedia: async () => null },
    "./modeling/access": { parseAccessRules },
    "./modeling/entityTypes": { resolveBundleEntityType },
    "./discovery/redirects/history": { recordDiscoverySlugRedirect: async () => undefined },
    "./post-password": {
      SQL_NOT_PASSWORD_PROTECTED_POST: "NOT EXISTS (SELECT 1 FROM post_password_protection pp WHERE pp.post_id = p.id AND pp.password_version > 0 AND pp.password_hash IS NOT NULL AND pp.password_hash <> '')",
    },
    "./types": { ROLE_RANK },
  });
  return { posts, queries };
}

test("post lists apply the same SQL ACL before COUNT and LIMIT/OFFSET without JavaScript filtering", async () => {
  const { posts, queries } = postsHarness([{
    id: 7, access: { view_roles: ["author"] }, entity_type: "post", base_type: "post",
  }]);
  const result = await posts.listPosts({ type: "post", status: "publish", page: 2, perPage: 5, viewer: null });
  assert.deepEqual(result, { items: [], total: 7 });

  const count = queries.find((query) => query.sql.includes("COUNT(*) AS c"));
  const select = queries.find((query) => query.sql.includes("SELECT p.* FROM posts p"));
  assert.ok(count && select);
  for (const query of [count, select]) {
    assert.match(query.sql, /NOT EXISTS/);
    assert.match(query.sql, /model_entity_bundles pb/);
    assert.match(query.sql, /p\.status=\$2/);
  }
  const countWhere = count.sql.slice(count.sql.indexOf("WHERE")).trim();
  const selectWhere = select.sql.slice(select.sql.indexOf("WHERE"), select.sql.indexOf(" ORDER BY")).trim();
  assert.equal(selectWhere, countWhere);
  assert.ok(select.sql.indexOf("NOT EXISTS") < select.sql.indexOf("LIMIT"));
  assert.deepEqual(count.params, ["post", "publish", 7, 0, ROLE_RANK.author]);
  assert.deepEqual(select.params, ["post", "publish", 7, 0, ROLE_RANK.author, 5, 5]);
  assert.ok(queries.findIndex((query) => query === count) < queries.findIndex((query) => query === select));
});

test("missing viewer preserves unrestricted management lists and publication filters", async () => {
  const { posts, queries } = postsHarness();
  const result = await posts.listPosts({ type: "post", status: "any", page: 1, perPage: 5 });
  assert.deepEqual(result, { items: [], total: 7 });
  assert.equal(queries.some((query) => query.sql.includes("FROM model_content_types")), false);
  const count = queries.find((query) => query.sql.includes("COUNT(*) AS c"));
  const select = queries.find((query) => query.sql.includes("SELECT p.* FROM posts p"));
  assert.ok(count && select);
  assert.doesNotMatch(count.sql, /model_entity_bundles/);
  assert.doesNotMatch(select.sql, /model_entity_bundles/);
  assert.deepEqual(count.params, ["post"]);
  assert.deepEqual(select.params, ["post", 5, 0]);
});

test("public list callers resolve and pass viewers while management studio stays unrestricted", () => {
  const paths = [
    "../app/api/public/posts/route.ts",
    "../app/api/public/creators/[username]/route.ts",
    "../app/api/content/search/route.ts",
    "../app/(site)/page.tsx",
    "../app/(site)/topics/[slug]/page.tsx",
    "../app/(site)/labels/[slug]/page.tsx",
    "../app/(site)/search/page.tsx",
    "../app/(site)/creators/[slug]/page.tsx",
    "../components/site/SiteFooter.tsx",
    "../components/site/theme/ThemeFooter.tsx",
    "../app/journal/feed/route.ts",
  ];
  for (const path of paths) {
    const text = source(path);
    assert.match(text, /currentUser\(\)/, `${path} must resolve the viewer`);
    assert.match(text, /listPosts\([\s\S]*?\bviewer\b/, `${path} must pass the viewer`);
    assert.match(text, /status: "publish"/, `${path} must retain publication filtering`);
  }

  const mobile = source("../app/api/mobile/content/route.ts");
  assert.match(mobile, /viewer: user!/);
  assert.doesNotMatch(mobile, /result\.items\.filter/);
  assert.match(mobile, /status: canSeeAll \? \(status as any\) : "any"/);

  const studio = source("../app/studio/page.tsx");
  assert.doesNotMatch(studio, /listPosts\([^)]*\bviewer\b/);
  assert.match(studio, /listPosts\(\{ type: "post", status: "any", perPage: 5 \}\)/);
});

test("post details, metadata, locale alternates, redirects, and adjacent links enforce the final root ACL", () => {
  const api = source("../app/api/public/post/[slug]/route.ts");
  assert.match(api, /currentUser\(\)/);
  assert.match(api, /canViewEntity\(user, context\)/);
  assert.match(api, /post\.status !== "publish"/);

  const content = source("../app/api/public/content/route.ts");
  assert.match(content, /currentUser\(\)/);
  assert.match(content, /canViewEntity\(user, context\)/);
  assert.match(content, /post\.status !== "publish"/);

  const read = source("../app/(site)/read/[slug]/page.tsx");
  assert.equal((read.match(/canViewEntity\(viewer, context\)/g) || []).length, 2);
  assert.match(read, /getPostBySlugAnyLang\(slug, "post"\)/);
  assert.match(read, /getPostTranslations\(post\.id, viewer\)/);
  assert.match(read, /findSlugRedirect\(slug, viewer\)/);
  assert.match(read, /adjacentPosts\(item, viewer\)/);

  const home = source("../app/(site)/page.tsx");
  assert.match(home, /canViewEntity\(viewer, context\)/);
  assert.equal((home.match(/canReadPublishedPost\(/g) || []).length, 3);

  const languages = exportedFunction(source("../lib/languages.ts"), "getPostTranslations");
  assert.match(languages, /viewer\?: User \| null/);
  assert.match(languages, /if \(viewer === undefined\) return rows/);
  assert.match(languages, /canViewEntity\(viewer, context\)/);
  const layout = source("../app/(site)/layout.tsx");
  assert.match(layout, /const path = getCurrentPath\(\);/);
  assert.match(layout, /switcherLinksForPath\(lang, path, viewer\)/);
});

test("sitemap post rows and author URLs use anonymous bundle ACLs", () => {
  const sitemap = source("../app/sitemap.ts");
  assert.match(sitemap, /getDiscoveryCatalog\(\)/);
  const catalog = source("../lib/discovery/outputs/catalog.ts");
  assert.match(catalog, /compilePostViewAccessPredicate\(contentTypes, null, postParams\)/);
  assert.match(catalog, /SQL_NOT_PASSWORD_PROTECTED_POST/);
  assert.match(catalog, /FROM posts p[\s\S]*?WHERE p\.status='publish' AND \$\{postAccess\}[\s\S]*?SQL_NOT_PASSWORD_PROTECTED_POST/);
  assert.match(catalog, /p\.status='publish' AND p\.type='post' AND \$\{postAccess\}[\s\S]*?SQL_NOT_PASSWORD_PROTECTED_POST/);
});

test("post list source places viewer ACL compilation before shared count and page SQL", () => {
  const posts = source("../lib/posts.ts");
  const list = exportedFunction(posts, "listPosts");
  assert.match(posts, /viewer\?: User \| null/);
  assert.match(list, /if \(q\.viewer !== undefined\)[\s\S]*?loadPostViewAccessPredicate\(q\.viewer, params\)/);
  const acl = list.indexOf("loadPostViewAccessPredicate(q.viewer, params)");
  const whereSql = list.indexOf("const whereSql");
  const count = list.indexOf("SELECT COUNT(*) AS c FROM posts p ${whereSql}");
  const select = list.indexOf("SELECT p.* FROM posts p ${whereSql}");
  assert.ok(acl >= 0 && whereSql > acl && count > whereSql && select > count);
  assert.doesNotMatch(list, /\.filter\(/);
});

test("comment reads apply published post ACLs before COUNT and pagination", async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    async one(sql: string, ...params: unknown[]) {
      queries.push({ sql, params });
      return sql.includes("COUNT(*)") ? { c: 2 } : undefined;
    },
    async many(sql: string, ...params: unknown[]) {
      queries.push({ sql, params });
      return [];
    },
  };
  const comments = loadModule("../lib/comments.ts", {
    "./db": { getDb: () => db, now: () => "2026-01-01T00:00:00.000Z" },
    "./posts": {
      loadPostViewAccessPredicate: async (_viewer: unknown, params: unknown[]) => {
        params.push("visible-post-acl");
        return "p.id IN (SELECT id FROM visible_posts)";
      },
    },
  });

  assert.deepEqual(await comments.listComments({ status: "approved", postId: 4, viewer: null }), { items: [], total: 2 });
  const count = queries.find((query) => query.sql.includes("COUNT(*)"));
  const select = queries.find((query) => query.sql.includes("SELECT c.*"));
  assert.ok(count && select);
  for (const query of [count, select]) {
    assert.match(query.sql, /p\.status='publish'/);
    assert.match(query.sql, /p\.id IN \(SELECT id FROM visible_posts\)/);
  }
  assert.deepEqual(count.params, ["approved", 4, "visible-post-acl"]);
  assert.deepEqual(select.params, ["approved", 4, "visible-post-acl", 20, 0]);

  queries.length = 0;
  assert.equal(await comments.getComment(9, null), null);
  assert.match(queries[0].sql, /p\.status='publish'/);
  assert.deepEqual(queries[0].params, [9, "visible-post-acl"]);
});

test("comment HTTP boundaries conceal restricted posts and guest emails", () => {
  const list = source("../app/api/content/comments/route.ts");
  assert.match(list, /viewer: canManage\(u\) \? undefined : u/);
  assert.match(list, /author_email: ""/);
  assert.match(list, /post\.status !== "publish"/);
  assert.match(list, /canViewEntity\(u, context\)/);
  assert.match(list, /parent\.post_id !== postId/);
  assert.match(list, /parent\.status !== "approved"/);

  const detail = source("../app/api/content/comments/[id]/route.ts");
  assert.match(detail, /getComment\(id, manager \? undefined : user\)/);
  assert.match(detail, /c\.status !== "approved"/);
  assert.match(detail, /author_email: ""/);
});
