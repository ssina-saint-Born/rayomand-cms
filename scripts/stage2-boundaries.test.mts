import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { canViewEntity } from "../lib/modeling/access";
import { serializePublicPostDetail, serializePublicPostSummary } from "../lib/public-post-serializer";
import type { Media, Post, User } from "../lib/types";

const nativeRequire = createRequire(import.meta.url);

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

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
    localRequire, module, module.exports, filename, dirname(filename),
  );
  return module.exports;
}

function user(id: number, role: User["role"]): User {
  return {
    id, role, username: `user-${id}`, email: null, display_name: `User ${id}`,
    bio: "", created_at: "2026-01-01T00:00:00.000Z",
  };
}

function media(overrides: Partial<Media> = {}): Media {
  return {
    id: 31, filename: "spring.jpg", stored_name: "spring.jpg", mime: "image/jpeg",
    size: 1234, width: null, height: null, alt: "", caption: "", title: "spring",
    uploaded_by: 1, visibility: "public", access_role: "subscriber",
    created_at: "2026-01-01T00:00:00.000Z", url: "/uploads/spring.jpg", ...overrides,
  };
}

function postFixture(overrides: Partial<Post> = {}): Post {
  return {
    id: 128,
    type: "post",
    title: "Spring Collection",
    slug: "spring-collection",
    content: [{ id: "p1", type: "paragraph", attrs: { text: "Secret body" } }],
    excerpt: "Authored excerpt",
    status: "publish",
    author_id: 1,
    parent_id: 0,
    featured_media_id: 31,
    comment_status: "open",
    sticky: 0,
    format: "standard",
    menu_order: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-12-02T09:00:00.000Z",
    published_at: "2026-11-30T08:12:00.000Z",
    lang: "en",
    translation_id: 128,
    author: user(1, "author"),
    categories: [],
    tags: [],
    featured_media: media(),
    ...overrides,
  };
}

test("serializePublicPostSummary redacts protected content without changing wire keys", () => {
  const summary = serializePublicPostSummary(postFixture(), null, { redactContent: true });

  assert.deepEqual(Object.keys(summary).sort(), [
    "id", "slug", "title", "excerpt", "url", "published_at", "updated_at",
    "author", "categories", "tags", "featured_image",
  ].sort());
  assert.equal(summary.excerpt, "");
  assert.equal(summary.featured_image, null);
});

function loadPostDetailRoute(options: {
  post: Post;
  viewer: User | null;
  canEdit: boolean;
  passwordState: { protected: boolean; unlocked: boolean; version: number; clientHash: string };
}) {
  const calls = { passwordState: 0, layouts: 0, references: 0 };
  const route = loadModule("../app/api/public/post/[slug]/route.ts", {
    "@/lib/posts": {
      getPostBySlug: async (slug: string, type: string) =>
        slug === options.post.slug && options.post.type === type ? options.post : null,
    },
    "@/lib/options": {
      getSettings: async () => ({ site_title: "My Site", tagline: "Tagline", theme: "my-theme" }),
    },
    "@/lib/theme/resolve": {
      resolveActiveTheme: async () => ({ theme: { slug: "my-theme", tokens: {}, layout: {} } }),
    },
    "@/lib/i18n-server": { getLocale: () => "en" },
    "@/lib/auth": { currentUser: async () => options.viewer, canEdit: () => options.canEdit },
    "@/lib/post-password": {
      getContentPasswordState: async () => {
        calls.passwordState++;
        return options.passwordState;
      },
    },
    "@/lib/modeling/access": {
      canViewEntity,
      getEntityAccessContext: async () => ({
        row: options.post, contentType: null, ownerUserId: null, bundleMismatch: false,
      }),
    },
    "@/lib/modeling/layouts": {
      listLayouts: async () => { calls.layouts++; return []; },
    },
    "@/lib/block-references": {
      resolveBlockReferences: async () => { calls.references++; return {}; },
    },
    "@/lib/public-post-serializer": { serializePublicPostDetail },
  });
  return { route, calls };
}

function loadContentDetailRoute(options: {
  post: Post;
  viewer: User | null;
  canEdit: boolean;
  passwordState: { protected: boolean; unlocked: boolean; version: number; clientHash: string };
}) {
  const calls = { passwordState: 0, layouts: 0, references: 0 };
  const route = loadModule("../app/api/public/content/route.ts", {
    "@/lib/posts": {
      getPostBySlug: async (slug: string, type: string) =>
        slug === options.post.slug && options.post.type === type ? options.post : null,
    },
    "@/lib/options": {
      getSettings: async () => ({ site_title: "My Site", tagline: "Tagline", theme: "my-theme" }),
    },
    "@/lib/theme/resolve": {
      resolveActiveTheme: async () => ({ theme: { slug: "my-theme", tokens: {}, layout: {} } }),
    },
    "@/lib/auth": { currentUser: async () => options.viewer, canEdit: () => options.canEdit },
    "@/lib/post-password": {
      getContentPasswordState: async () => {
        calls.passwordState++;
        return options.passwordState;
      },
    },
    "@/lib/modeling/access": {
      canViewEntity,
      getEntityAccessContext: async () => ({
        row: options.post, contentType: null, ownerUserId: null, bundleMismatch: false,
      }),
    },
    "@/lib/modeling/layouts": {
      listLayouts: async () => { calls.layouts++; return []; },
    },
    "@/lib/block-references": {
      resolveBlockReferences: async () => { calls.references++; return {}; },
    },
    "@/lib/i18n-server": { getLocale: () => "en" },
    "@/lib/public-post-serializer": { serializePublicPostDetail },
  });
  return { route, calls };
}

async function invokeDetail(
  kind: "post" | "content",
  harness: ReturnType<typeof loadPostDetailRoute> | ReturnType<typeof loadContentDetailRoute>,
  post: Post,
) {
  if (kind === "post") {
    return (harness.route as any).GET(
      new Request(`http://localhost/api/public/post/${post.slug}`),
      { params: { slug: post.slug } },
    );
  }
  return (harness.route as any).GET(
    new Request(`http://localhost/api/public/content?slug=${post.slug}&type=${post.type}`),
  );
}

const lockedState = { protected: true, unlocked: false, version: 2, clientHash: "hash" };
const unlockedState = { protected: true, unlocked: true, version: 2, clientHash: "hash" };

test("public detail routes return 403 for locked password-protected posts", async () => {
  for (const kind of ["post", "content"] as const) {
    const post = postFixture();
    const harness = kind === "post"
      ? loadPostDetailRoute({ post, viewer: user(2, "subscriber"), canEdit: false, passwordState: lockedState })
      : loadContentDetailRoute({ post, viewer: user(2, "subscriber"), canEdit: false, passwordState: lockedState });
    const res = await invokeDetail(kind, harness, post);

    assert.equal(res.status, 403, kind);
    assert.equal(res.headers.get("cache-control"), "no-store", kind);
    const body = await res.json();
    assert.equal(body.code, "password_required", kind);
    assert.equal(body.password_protected, true, kind);
    assert.equal(body.post_id, post.id, kind);
    assert.equal(body.message_key, "This content is password-protected.", kind);
    for (const key of ["blocks", "excerpt", "featured_image", "resolved_links", "post"]) {
      assert.equal(Object.prototype.hasOwnProperty.call(body, key), false, `${kind} leaked ${key}`);
    }
  }
});

test("public detail routes allow editors and unlocked password-protected viewers", async () => {
  for (const kind of ["post", "content"] as const) {
    for (const scenario of [
      { viewer: user(3, "editor"), canEdit: true, passwordState: lockedState },
      { viewer: user(2, "subscriber"), canEdit: false, passwordState: unlockedState },
    ]) {
      const post = postFixture();
      const harness = kind === "post"
        ? loadPostDetailRoute({ post, ...scenario })
        : loadContentDetailRoute({ post, ...scenario });
      const res = await invokeDetail(kind, harness, post);

      assert.equal(res.status, 200, `${kind} ${scenario.canEdit ? "editor" : "unlocked"}`);
      const body = await res.json();
      assert.equal(body.post.id, post.id);
      assert.equal((harness.calls as any).passwordState, 1);
    }
  }
});

function loadCreatorRoute(options: {
  creator: User;
  viewer: User | null;
  canEdit: boolean;
  items: Post[];
  protectedIds?: Set<number>;
}) {
  const calls = {
    listPosts: [] as any[],
    protectedIds: [] as number[][],
  };
  let protectedCalls = 0;
  const route = loadModule("../app/api/public/creators/[username]/route.ts", {
    "@/lib/users": { getUserByUsername: async () => options.creator },
    "@/lib/posts": {
      listPosts: async (query: any) => {
        calls.listPosts.push(query);
        return { items: options.items, total: options.items.length };
      },
    },
    "@/lib/auth": { currentUser: async () => options.viewer, canEdit: () => options.canEdit },
    "@/lib/post-password": {
      getProtectedPostIds: async (ids: number[]) => {
        protectedCalls++;
        calls.protectedIds.push(ids);
        return options.protectedIds ?? new Set<number>();
      },
    },
  });
  return { route, calls, protectedCalls: () => protectedCalls };
}

test("creator route passes viewer to listPosts and redacts protected excerpts for non-editors", async () => {
  const creator = user(1, "author");
  const protectedPost = postFixture({ id: 201, slug: "locked", excerpt: "Locked excerpt" });
  const publicPost = postFixture({ id: 202, slug: "open", excerpt: "Open excerpt" });
  const harness = loadCreatorRoute({
    creator,
    viewer: null,
    canEdit: false,
    items: [protectedPost, publicPost],
    protectedIds: new Set([protectedPost.id]),
  });
  const res = await harness.route.GET(new Request("http://localhost/api/public/creators/user-1"), {
    params: { username: creator.username },
  });

  assert.equal(res.status, 200);
  assert.equal(harness.calls.listPosts.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(harness.calls.listPosts[0], "viewer"), true);
  assert.equal(harness.calls.listPosts[0].viewer, null);
  assert.equal(harness.calls.listPosts[0].status, "publish");
  assert.deepEqual(harness.calls.protectedIds, [[protectedPost.id, publicPost.id]]);
  const body = await res.json();
  assert.equal(body.posts[0].excerpt, "");
  assert.equal(body.posts[1].excerpt, "Open excerpt");
});

test("creator route skips excerpt redaction for editors", async () => {
  const creator = user(1, "author");
  const protectedPost = postFixture({ id: 201, slug: "locked", excerpt: "Locked excerpt" });
  const harness = loadCreatorRoute({
    creator,
    viewer: user(3, "editor"),
    canEdit: true,
    items: [protectedPost],
  });
  const res = await harness.route.GET(new Request("http://localhost/api/public/creators/user-1"), {
    params: { username: creator.username },
  });

  assert.equal(res.status, 200);
  assert.equal(harness.protectedCalls(), 0);
  assert.equal((await res.json()).posts[0].excerpt, "Locked excerpt");
});

test("unlock route returns 404 for ACL-denied posts before password state or unlock", async () => {
  const counters = { state: 0, unlock: 0, grant: 0, canView: 0 };
  const post = postFixture();
  const route = loadModule("../app/api/content/password/unlock/route.ts", {
    "@/lib/api": {
      ok: (data: any, status = 200) => Response.json(data, { status }),
      fail: (message: string, status = 400) => Response.json({ error: message, message_key: message, code: status }, { status }),
      readBody: async () => ({ id: post.id, password: "secret" }),
    },
    "@/lib/discovery/http": { validateMutationRequest: () => null },
    "@/lib/posts": { getPost: async () => post },
    "@/lib/auth": { currentUser: async () => null },
    "@/lib/modeling/access": {
      getEntityAccessContext: async () => ({
        row: post,
        contentType: { access: { view_roles: ["editor"] } },
        ownerUserId: null,
        bundleMismatch: false,
      }),
      canViewEntity: () => { counters.canView++; return false; },
    },
    "@/lib/post-password": {
      getContentPasswordState: async () => {
        counters.state++;
        return { protected: true, unlocked: false, version: 1, clientHash: "hash" };
      },
      unlockContentPassword: async () => { counters.unlock++; return true; },
      grantContentUnlock: () => { counters.grant++; },
    },
  });
  const res = await route.POST(new Request("http://localhost/api/content/password/unlock", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: post.id, password: "secret" }),
  }));

  assert.equal(res.status, 404);
  assert.equal(counters.canView, 1);
  assert.equal(counters.state, 0);
  assert.equal(counters.unlock, 0);
  assert.equal(counters.grant, 0);
});

function loadInstallRoute(options: {
  pkg: any;
  warnings?: any[] | (() => any[]);
  scanError?: Error;
}) {
  const calls = {
    logs: [] as unknown[][],
    installs: [] as any[],
    scans: [] as any[],
  };
  class PackageError extends Error {}
  const route = loadModule("../app/api/content/themes/install/route.ts", {
    "@/lib/api": {
      auth: async () => ({ user: user(1, "administrator") }),
      readBody: async () => ({ serial: "SERIAL-1" }),
      ok: (data: any, status = 200) => Response.json(data, { status }),
      fail: (message: string, status = 400) => Response.json({ error: message, message_key: message, code: status }, { status }),
    },
    "next/headers": { headers: () => new Headers({ host: "cms.example.com" }) },
    "@/lib/theme/vendor": {
      getVendorConfig: async () => ({ base: "https://vendor.example", fingerprint: "fp-1" }),
      activateSerial: async () => ({ ok: true, downloadUrl: "https://vendor.example/pkg.zip", theme: "site-theme" }),
      fetchPackage: async () => options.pkg,
      logVendorInstall: async (...args: unknown[]) => { calls.logs.push(args); },
    },
    "@/lib/theme/install": {
      installPackage: async (pkg: any, opts: any) => {
        calls.installs.push({ pkg, opts });
        return {
          ok: true, slug: pkg.manifest.slug, installClass: pkg.manifest.install_class,
          status: "installed", message: "installed",
        };
      },
    },
    "@/lib/theme/package": { PackageError },
    "@/lib/theme/auto-package": {
      scanFrontendContract: (files: any) => {
        calls.scans.push(files);
        if (options.scanError) throw options.scanError;
        return typeof options.warnings === "function" ? options.warnings() : (options.warnings ?? []);
      },
    },
    "@/lib/theme/public-api-contract": {
      buildAiFixPrompt: (warnings: any[]) => `FIX:${warnings.map((warning) => warning.id).join(",")}`,
    },
  });
  return { route, calls };
}

const t2Package = (slug = "site") => ({
  manifest: { slug, install_class: "t2", version: "1.0.0", cms_major: 1 },
  files: new Map([["src/App.tsx", Buffer.from("fetch('/api/public/nope')")]]),
  theme: null,
});

test("vendor install route rejects t2 contract warnings with 422 and never installs", async () => {
  const pkg = t2Package();
  const warnings = [{
    id: "unknown-endpoint", severity: "warning", summary: "bad endpoint",
    file: "src/App.tsx", line: 1, fixInstruction: "use a real endpoint",
  }];
  const { route, calls } = loadInstallRoute({ pkg, warnings });
  const res = await route.POST(new Request("http://localhost/api/content/themes/install", { method: "POST" }));

  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, "contract_mismatch");
  assert.equal(body.fix_prompt, "FIX:unknown-endpoint");
  assert.deepEqual(body.warnings, warnings);
  assert.equal(calls.scans.length, 1);
  assert.equal(calls.scans[0], pkg.files);
  assert.equal(calls.installs.length, 0);
  const log = calls.logs.find((entry) => entry[5] === "contract_mismatch");
  assert.ok(log);
  assert.equal(log[0], "site");
  assert.equal(log[1], "t2");
});

test("vendor install route fails closed with 422 when the scanner throws", async () => {
  const pkg = t2Package();
  const { route, calls } = loadInstallRoute({
    pkg,
    warnings: [],
    scanError: new Error("scanner exploded"),
  });
  const res = await route.POST(new Request("http://localhost/api/content/themes/install", { method: "POST" }));

  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error, "scanner exploded");
  assert.equal(calls.scans.length, 1);
  assert.equal(calls.installs.length, 0);
  const log = calls.logs.find((entry) => entry[5] === "contract_scan_failed");
  assert.ok(log);
  assert.equal(log[0], "site");
  assert.equal(log[1], "t2");
  assert.equal(log[6], "scanner exploded");
});

test("vendor install route leaves t1 declarative packs unscanned and installable", async () => {
  const pkg = {
    manifest: { slug: "harbor", install_class: "t1", version: "1.0.0", cms_major: 1 },
    files: new Map(),
    theme: { slug: "harbor" },
  };
  const { route, calls } = loadInstallRoute({
    pkg,
    scanError: new Error("t1 must not be scanned"),
  });
  const res = await route.POST(new Request("http://localhost/api/content/themes/install", { method: "POST" }));

  assert.equal(res.status, 200);
  assert.equal(calls.scans.length, 0);
  assert.equal(calls.installs.length, 1);
});

function loadPostPasswordModule(options: {
  cookie?: string;
  dbOneResult?: any;
  dbManyResult?: any[];
}) {
  if (!process.env.MAIL_SESSION_SECRET) process.env.MAIL_SESSION_SECRET = "synthetic-stage2-post-password-secret";
  const calls = {
    dbOne: [] as any[],
    dbMany: [] as any[],
    timingSafeEqual: 0,
  };
  const realCrypto = nativeRequire("node:crypto");
  const db = {
    async one(sql: string, ...params: unknown[]) {
      calls.dbOne.push({ sql, params });
      return options.dbOneResult;
    },
    async many(sql: string, ...params: unknown[]) {
      calls.dbMany.push({ sql, params });
      return options.dbManyResult ?? [];
    },
    async execute() { return { id: 0, changes: 0 }; },
  };
  const mod = loadModule("../lib/post-password.ts", {
    "node:crypto": {
      createHmac: () => ({ update: () => ({ digest: () => "expected-cookie" }) }),
      randomBytes: realCrypto.randomBytes,
      timingSafeEqual: (a: Buffer, b: Buffer) => {
        calls.timingSafeEqual++;
        return realCrypto.timingSafeEqual(a, b);
      },
    },
    "next/headers": {
      cookies: () => ({
        get: () => options.cookie === undefined ? undefined : { value: options.cookie },
        set: () => undefined,
      }),
    },
    "./db": { getDb: () => db },
    "./password": { hashPassword: (value: string) => value, verifyPassword: () => true },
  });
  return { mod, calls };
}

test("getContentPasswordState compares cookies with timingSafeEqual", async () => {
  const { mod, calls } = loadPostPasswordModule({
    cookie: "expected-cookie",
    dbOneResult: { password_hash: "hash", password_version: 2 },
  });
  const state = await mod.getContentPasswordState(5, new Request("http://localhost/read/spring"));

  assert.equal(state.protected, true);
  assert.equal(state.unlocked, true);
  assert.equal(calls.timingSafeEqual, 1);
});

test("getProtectedPostIds sanitizes ids and avoids a query for empty input", async () => {
  const { mod, calls } = loadPostPasswordModule({
    dbManyResult: [{ post_id: "5" }],
  });

  assert.deepEqual(await mod.getProtectedPostIds([]), new Set());
  assert.equal(calls.dbMany.length, 0);

  const ids = await mod.getProtectedPostIds([0, -2, 5, 5, 2.5, Number.NaN]);
  assert.deepEqual(ids, new Set([5]));
  assert.equal(calls.dbMany.length, 1);
  assert.match(calls.dbMany[0].sql, /ANY\(\$1::int\[\]\)/);
  assert.deepEqual(calls.dbMany[0].params[0], [5]);
});

test("feed, search, references, public posts, and catalog wire password exclusions", () => {
  const feed = source("../app/journal/feed/route.ts");
  assert.match(feed, /excludePasswordProtected: !canEdit\(viewer\)/);

  const search = source("../app/api/content/search/route.ts");
  assert.match(search, /excludePasswordProtected: !canEdit\(viewer\)/);

  const references = source("../lib/block-references.ts");
  assert.match(references, /isContentProtected\(id\)/);
  assert.match(references, /excludePasswordProtected: true/);

  const publicPosts = source("../app/api/public/posts/route.ts");
  assert.match(publicPosts, /getProtectedPostIds\(/);
  assert.match(publicPosts, /redactContent: true/);

  const posts = source("../lib/posts.ts");
  assert.match(posts, /excludePasswordProtected\?: boolean/);
  assert.match(posts, /if \(q\.excludePasswordProtected\)[\s\S]*?SQL_NOT_PASSWORD_PROTECTED_POST/);

  const catalog = source("../lib/discovery/outputs/catalog.ts");
  const constantUses = catalog.match(/SQL_NOT_PASSWORD_PROTECTED_POST/g) || [];
  assert.ok(constantUses.length >= 3);
  assert.match(catalog, /WHERE p\.status='publish' AND \$\{postAccess\} AND \$\{SQL_NOT_PASSWORD_PROTECTED_POST\}/);
  assert.match(catalog, /WHERE p\.status='publish' AND p\.type='post' AND \$\{postAccess\} AND \$\{SQL_NOT_PASSWORD_PROTECTED_POST\}/);
});
