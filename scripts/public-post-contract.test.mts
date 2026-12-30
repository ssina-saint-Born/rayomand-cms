import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { canViewEntity } from "../lib/modeling/access";
import { serializePublicPostDetail, serializePublicPostSummary } from "../lib/public-post-serializer";
import { buildAiStarterPrompt } from "../lib/theme/public-api-contract";
import type { Block, Media, Post, User } from "../lib/types";

const nativeRequire = createRequire(import.meta.url);

function user(id: number, role: User["role"], overrides: Partial<User> = {}): User {
  return {
    id, role, username: `user-${id}`, email: null, display_name: `User ${id}`,
    bio: "", created_at: "2026-01-01T00:00:00.000Z", ...overrides,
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
    content: [{ id: "p1", type: "paragraph", attrs: { text: "Hello world" } }],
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
    author: user(1, "author", { username: "mina", display_name: "Mina", bio: "Writes about spring." }),
    categories: [{ id: 3, taxonomy: "category", name: "News", slug: "news", description: "", parent_id: 0 }],
    tags: [{ id: 7, taxonomy: "tag", name: "Sale", slug: "sale", description: "", parent_id: 0 }],
    featured_media: media(),
    ...overrides,
  };
}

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

test("serializePublicPostSummary emits the list wire shape with plaintext excerpt fallback", () => {
  const summary = serializePublicPostSummary(postFixture());

  assert.deepEqual(Object.keys(summary).sort(), [
    "id", "slug", "title", "excerpt", "url", "published_at", "updated_at",
    "author", "categories", "tags", "featured_image",
  ].sort());
  assert.deepEqual(summary.author, { name: "Mina", username: "mina" });
  assert.equal(Object.prototype.hasOwnProperty.call(summary.author, "bio"), false);
  assert.equal(summary.url, "/read/spring-collection");
  assert.equal(summary.excerpt, "Authored excerpt");
  assert.deepEqual(summary.categories, [{ slug: "news", name: "News" }]);
  assert.deepEqual(summary.tags, [{ slug: "sale", name: "Sale" }]);

  const fallback = serializePublicPostSummary(postFixture({
    excerpt: "",
    content: [{ id: "p1", type: "paragraph", attrs: { text: "a".repeat(300) } }],
  }));
  assert.equal(fallback.excerpt.length, 240);
  assert.equal(fallback.excerpt, "a".repeat(240));
});

test("serializePublicPostDetail emits the detail wire shape, redacts related rows, and preserves links", () => {
  const resolvedLinks = {
    rel1: [{ title: "Public Post", url: "/read/public-post" }, null],
  };
  const detail = serializePublicPostDetail(postFixture({
    excerpt: "",
    content: [{
      id: "rel1",
      type: "related",
      attrs: {
        title: "Related",
        items: [
          { kind: "entity", entity_type: "post", entity_id: 9, title: "Private Draft", url: "/read/private-draft" },
          { kind: "link", title: "External", url: "https://example.com" },
        ],
      },
    }],
  }), resolvedLinks);

  assert.deepEqual(Object.keys(detail).sort(), [
    "id", "type", "slug", "title", "excerpt", "blocks", "resolved_links", "html",
    "published_at", "updated_at", "author", "categories", "tags", "featured_image",
  ].sort());
  assert.deepEqual(detail.author, { name: "Mina", username: "mina", bio: "Writes about spring." });
  assert.equal(detail.excerpt, "");
  assert.equal(detail.html, null);
  assert.deepEqual(detail.blocks[0].attrs.items[0], { kind: "entity", entity_type: "post", entity_id: 9 });
  assert.deepEqual(detail.blocks[0].attrs.items[1], { kind: "link", title: "External", url: "https://example.com" });
  assert.equal(detail.resolved_links, resolvedLinks);
  assert.deepEqual(detail.resolved_links, resolvedLinks);
});

test("featured_image is fail-closed for private media and open for public media", () => {
  const privateMedia = media({
    id: 44, stored_name: "secret.jpg", visibility: "private", access_role: "editor",
    uploaded_by: 7, url: "/api/content/media/44/file",
  });
  const post = postFixture({ featured_media: privateMedia, featured_media_id: 44 });

  assert.equal(serializePublicPostSummary(post, null).featured_image, null);
  assert.equal(serializePublicPostSummary(post, user(2, "subscriber")).featured_image, null);
  assert.equal(serializePublicPostDetail(post, {}, null).featured_image, null);
  assert.equal(serializePublicPostSummary(post, user(3, "editor")).featured_image, "/api/content/media/44/file");
  assert.equal(serializePublicPostDetail(post, {}, user(7, "author")).featured_image, "/api/content/media/44/file");

  const publicPost = postFixture({
    featured_media: media({ id: 45, stored_name: "spring.jpg", visibility: "public", url: "/uploads/spring.jpg" }),
  });
  assert.equal(serializePublicPostSummary(publicPost, null).featured_image, "/uploads/spring.jpg");
});

test("canonical public post routes share the serializer and drop inline projections", () => {
  const posts = source("../app/api/public/posts/route.ts");
  assert.match(posts, /serializePublicPostSummary\(p, viewer\)/);
  assert.doesNotMatch(posts, /blocksToPlainText/);

  const detail = source("../app/api/public/post/[slug]/route.ts");
  assert.match(detail, /serializePublicPostDetail\(post, resolvedLinks, user\)/);
  assert.match(detail, /listLayouts\(post\.lang\)/);
  assert.match(detail, /resolveBlockReferences\(post\.content/);
  assert.doesNotMatch(detail, /redactRelatedEntityRows/);
  assert.doesNotMatch(detail, /post:\s*\{/);

  const content = source("../app/api/public/content/route.ts");
  assert.match(content, /serializePublicPostDetail\(post, resolvedLinks, user\)/);
  assert.match(content, /listLayouts\(post\.lang\)/);
  assert.match(content, /resolveBlockReferences\(post\.content/);
  assert.doesNotMatch(content, /redactRelatedEntityRows/);
  assert.doesNotMatch(content, /post:\s*\{/);
});

function loadContentRoute(options: {
  post: Post;
  other?: Post | null;
  viewer: User | null;
  postContext?: any;
  otherContext?: any;
  resolvedLinks?: Record<string, Array<{ title: string; url: string } | null>>;
  layouts?: any[];
}) {
  const calls = {
    getPostBySlug: [] as Array<[string, string]>,
    getEntityAccessContext: [] as Array<[string, number]>,
    listLayouts: [] as Array<string | undefined>,
    resolveBlockReferences: [] as Array<{ blocks: Block[]; context: any }>,
  };
  const route = loadModule("../app/api/public/content/route.ts", {
    "@/lib/posts": {
      getPostBySlug: async (slug: string, type: string) => {
        calls.getPostBySlug.push([slug, type]);
        if (slug !== options.post.slug) return null;
        if (options.post.type === type) return options.post;
        if (options.other && options.other.type === type) return options.other;
        return null;
      },
    },
    "@/lib/options": {
      getSettings: async () => ({ site_title: "My Site", tagline: "Tagline", theme: "my-theme" }),
    },
    "@/lib/theme/resolve": {
      resolveActiveTheme: async () => ({ theme: { slug: "my-theme", tokens: { bg: "#fff" }, layout: {} } }),
    },
    "@/lib/auth": {
      currentUser: async () => options.viewer,
      canEdit: (u: User | null) => !!u && ["administrator", "editor", "author", "contributor"].includes(u.role),
    },
    "@/lib/post-password": {
      getContentPasswordState: async () => ({ protected: false, unlocked: true, version: 0, clientHash: "" }),
    },
    "@/lib/modeling/access": {
      canViewEntity,
      getEntityAccessContext: async (table: string, id: number) => {
        calls.getEntityAccessContext.push([table, id]);
        if (id === options.post.id)
          return options.postContext ?? { row: options.post, contentType: null, ownerUserId: null, bundleMismatch: false };
        if (options.other && id === options.other.id)
          return options.otherContext ?? { row: options.other, contentType: null, ownerUserId: null, bundleMismatch: false };
        return { row: null, contentType: null, ownerUserId: null, bundleMismatch: false };
      },
    },
    "@/lib/modeling/layouts": {
      listLayouts: async (lang?: string) => { calls.listLayouts.push(lang); return options.layouts ?? []; },
    },
    "@/lib/block-references": {
      resolveBlockReferences: async (blocks: Block[], context: any) => {
        calls.resolveBlockReferences.push({ blocks, context });
        return options.resolvedLinks ?? {};
      },
    },
    "@/lib/i18n-server": { getLocale: () => "en" },
    "@/lib/public-post-serializer": { serializePublicPostDetail },
  });
  return { route, calls };
}

test("content route returns 404 for an unauthorized post before checking ambiguous slugs", async () => {
  const post = postFixture();
  const other = postFixture({ id: 129, type: "page", title: "Spring Page" });
  const { route, calls } = loadContentRoute({
    post,
    other,
    viewer: null,
    postContext: { row: post, contentType: { access: { view_roles: ["editor"] } }, ownerUserId: null, bundleMismatch: false },
    otherContext: { row: other, contentType: null, ownerUserId: null, bundleMismatch: false },
  });

  const res = await route.GET(new Request("http://localhost/api/public/content?slug=spring-collection&type=post"));
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Not found" });
  assert.deepEqual(calls.getPostBySlug, [["spring-collection", "post"]]);
  assert.deepEqual(calls.getEntityAccessContext, [["posts", post.id]]);
  assert.equal(calls.listLayouts.length, 0);
  assert.equal(calls.resolveBlockReferences.length, 0);
});

test("content route returns 409 when the other published sibling is viewable", async () => {
  const author = user(1, "author");
  const post = postFixture();
  const other = postFixture({ id: 129, type: "page", title: "Spring Page" });
  const { route, calls } = loadContentRoute({
    post,
    other,
    viewer: author,
    postContext: { row: post, contentType: { access: { view_roles: ["author"] } }, ownerUserId: null, bundleMismatch: false },
    otherContext: { row: other, contentType: { access: { view_roles: ["author"] } }, ownerUserId: null, bundleMismatch: false },
  });

  const res = await route.GET(new Request("http://localhost/api/public/content?slug=spring-collection&type=post"));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "Ambiguous slug");
  assert.deepEqual(calls.getEntityAccessContext, [["posts", post.id], ["posts", other.id]]);
});

test("content route returns 200 when the other published sibling is not viewable", async () => {
  const author = user(1, "author");
  const post = postFixture();
  const other = postFixture({ id: 129, type: "page", title: "Spring Page" });
  const { route } = loadContentRoute({
    post,
    other,
    viewer: author,
    postContext: { row: post, contentType: { access: { view_roles: ["author"] } }, ownerUserId: null, bundleMismatch: false },
    otherContext: { row: other, contentType: { access: { view_roles: ["editor"] } }, ownerUserId: null, bundleMismatch: false },
  });

  const res = await route.GET(new Request("http://localhost/api/public/content?slug=spring-collection&type=post"));
  assert.equal(res.status, 200);
});

test("content route 200 response includes site.locale, featured_image, and resolved_links object map", async () => {
  const author = user(1, "author");
  const post = postFixture();
  const resolvedLinks = { rel1: [{ title: "Public Post", url: "/read/public-post" }, null] };
  const layouts = [{ id: 5, machine_name: "main", label: "Main", description: "", regions: [], created_at: "", updated_at: "" }];
  const { route, calls } = loadContentRoute({
    post,
    viewer: author,
    resolvedLinks,
    layouts,
    postContext: { row: post, contentType: null, ownerUserId: null, bundleMismatch: false },
  });

  const res = await route.GET(new Request("http://localhost/api/public/content?slug=spring-collection&type=post"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.site, { title: "My Site", locale: "en" });
  assert.equal(body.post.featured_image, "/uploads/spring.jpg");
  assert.deepEqual(body.post.resolved_links, resolvedLinks);
  assert.equal(Array.isArray(body.post.resolved_links), false);
  assert.deepEqual(calls.listLayouts, ["en"]);
  assert.equal(calls.resolveBlockReferences.length, 1);
  assert.equal(calls.resolveBlockReferences[0].context.post, post);
  assert.equal(calls.resolveBlockReferences[0].context.viewer, author);
  assert.equal(calls.resolveBlockReferences[0].context.currentLang, "en");
  assert.equal(calls.resolveBlockReferences[0].context.layouts, layouts);
});

test("FRONTEND-INTEGRATION.md and starter prompt stay in sync with the detail contract", () => {
  const doc = source("../FRONTEND-INTEGRATION.md");
  assert.equal(doc.includes('"resolved_links": [ ]'), false);
  assert.doesNotMatch(doc, /"resolved_links"\s*:\s*\[\s*\]/);

  const contentExampleStart = doc.indexOf("**`GET /api/public/content?slug=spring-collection&type=post`**");
  assert.notEqual(contentExampleStart, -1);
  const contentExampleEnd = doc.indexOf("**`GET /api/public/categories`", contentExampleStart);
  assert.notEqual(contentExampleEnd, -1);
  const contentExample = doc.slice(contentExampleStart, contentExampleEnd);
  assert.match(contentExample, /"featured_image": "\/uploads\/spring\.jpg"/);
  assert.match(contentExample, /"resolved_links": \{\s*\}/);
  assert.match(contentExample, /"site": \{[^}]*"locale": "en"/);

  const section123Start = doc.indexOf("### 12.3 Public headless APIs");
  assert.notEqual(section123Start, -1);
  const section123End = doc.indexOf("### 12.4", section123Start);
  const section123 = doc.slice(section123Start, section123End < 0 ? undefined : section123End);
  const contentRow = section123.split("\n").find((line) => line.startsWith("| `/api/public/content` |"));
  assert.ok(contentRow, "section 12.3 must list /api/public/content");
  assert.match(contentRow, /featured_image/);
  assert.match(contentRow, /resolved_links/);
  assert.match(contentRow, /site:\{title,locale\}/);

  const prompt = buildAiStarterPrompt();
  assert.match(prompt, /resolved_links \(an object map keyed by block id/);
  assert.equal(prompt.includes("Record<blockId, Array<{ title, url } | null>>"), true);
  assert.match(prompt, /never an array/);
  assert.match(prompt, /On LIST, excerpt falls back to plaintext from blocks \(max 240 chars\)/);
  assert.match(prompt, /authored excerpt unchanged on DETAIL/);
});
