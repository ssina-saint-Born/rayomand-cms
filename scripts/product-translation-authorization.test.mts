import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { canViewEntity } from "../lib/modeling/access";
import { normalizeProductInput, PRODUCT_CACHE_ENTITY_TYPE } from "../lib/shop/products";
import type { User } from "../lib/types";

function user(id: number, role: User["role"]): User {
  return {
    id,
    role,
    username: `user-${id}`,
    email: null,
    display_name: `User ${id}`,
    bio: "",
    created_at: "2026-01-01T00:00:00.000Z",
  };
}

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

function exportedFunction(text: string, name: string): string {
  const asyncStart = text.indexOf(`export async function ${name}`);
  const start = asyncStart >= 0 ? asyncStart : text.indexOf(`export function ${name}`);
  assert.notEqual(start, -1, `missing exported function ${name}`);
  const end = text.indexOf("\nexport ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

test("public entity reads preserve unconfigured bundles and fail closed for restricted or malformed ACLs", () => {
  const author = user(1, "author");
  const contributor = user(2, "contributor");
  const editor = user(3, "editor");

  assert.equal(canViewEntity(null, { contentType: null, ownerUserId: null, bundleMismatch: false }), true);
  assert.equal(canViewEntity(null, { contentType: { access: {} } as any, ownerUserId: null, bundleMismatch: false }), true);
  assert.equal(canViewEntity(null, { contentType: { access: { view_roles: ["author"] } } as any, ownerUserId: null, bundleMismatch: false }), false);
  assert.equal(canViewEntity(author, { contentType: { access: { view_roles: ["author"] } } as any, ownerUserId: null, bundleMismatch: false }), true);
  assert.equal(canViewEntity(contributor, { contentType: { access: { view_roles: ["author"] } } as any, ownerUserId: null, bundleMismatch: false }), false);
  assert.equal(canViewEntity(author, { contentType: { access: { owner_view: true } } as any, ownerUserId: author.id, bundleMismatch: false }), true);
  assert.equal(canViewEntity(contributor, { contentType: { access: "{bad" } as any, ownerUserId: null, bundleMismatch: false }), false);
  assert.equal(canViewEntity(editor, { contentType: { access: { view_roles: "author" } } as any, ownerUserId: null, bundleMismatch: false }), false);
  assert.equal(canViewEntity(editor, { contentType: { access: {} } as any, ownerUserId: null, bundleMismatch: true }), false);
});

test("content type inserts match their column and parameter counts", () => {
  const create = exportedFunction(source("../lib/modeling/contentTypes.ts"), "createContentType");
  assert.match(create, /INSERT INTO model_content_types \([^)]*\) VALUES \(\$1,\$2,\$3,\$4,\$5,\$6,\$7,\$8,\$9\) RETURNING id/);
  assert.doesNotMatch(create, /\$10/);
});

test("moderated product normalization ignores direct status writes while legacy publication remains available", () => {
  assert.equal(normalizeProductInput({ name: "New", status: "publish" }, undefined, true).status, "draft");
  assert.equal(normalizeProductInput({ name: "Existing", status: "private" }, { status: "publish" }, true).status, "publish");
  assert.equal(normalizeProductInput({ name: "Existing", status: "draft" }, { status: "publish" }, true).status, "publish");
  assert.equal(normalizeProductInput({ name: "Legacy", status: "publish" }, undefined, false).status, "publish");
  assert.equal(normalizeProductInput({ name: "Legacy draft", status: "draft" }, undefined, false).status, "draft");
});

test("product cache invalidation uses the Views base and follows stock, sales, and rating writes", () => {
  const products = source("../lib/shop/products.ts");
  assert.equal(PRODUCT_CACHE_ENTITY_TYPE, "products");
  assert.match(products, /invalidateEntityTypeCache\(language\.slug, PRODUCT_CACHE_ENTITY_TYPE\)/);
  for (const name of ["adjustStock", "bumpSales", "refreshRating"]) {
    assert.match(exportedFunction(products, name), /invalidateProductCache\(\)/, `${name} must invalidate product caches`);
  }
  assert.doesNotMatch(products, /invalidateEntityTypeCache\([^\n]*["']product["']/);
});

test("product list ACL predicates are shared by count and page queries", () => {
  const products = source("../lib/shop/products.ts");
  const list = exportedFunction(products, "listProducts");
  const compiler = exportedFunction(products, "compileProductViewAccessPredicate");
  assert.match(list, /where\.push\(compileProductViewAccessPredicate\(accessTypes, viewer, params\)\)/);
  assert.match(list, /COUNT\(\*\) c FROM products p \$\{accessWhereSql\}/);
  assert.match(list, /SELECT p\.\* FROM products p \$\{accessWhereSql\}/);
  assert.match(compiler, /parseAccessRules\(contentType\.access\)/);
  assert.match(compiler, /model_entity_bundles pb/);
  assert.match(compiler, /pct\.id IS NULL/);
});

test("product deletion requires delete access and removes model children before parent rows", () => {
  const products = source("../lib/shop/products.ts");
  const deletion = exportedFunction(products, "deleteProduct");
  assert.match(deletion, /assertProductAccess\(user, "delete", id\)/);
  const fields = deletion.indexOf("DELETE FROM model_field_values");
  const bundles = deletion.indexOf("DELETE FROM model_entity_bundles");
  const children = deletion.indexOf("DELETE FROM products WHERE parent_id");
  const parent = deletion.indexOf("DELETE FROM products WHERE id");
  assert.ok(fields >= 0 && bundles > fields && children > bundles && parent > children);
});

test("public post and product details evaluate bundle view ACLs for every reader", () => {
  for (const path of ["../app/api/public/post/[slug]/route.ts", "../app/api/storefront/products/[id]/route.ts"]) {
    const route = source(path);
    assert.match(route, /currentUser\(\)/);
    assert.match(route, /canViewEntity\(user, context\)/);
  }
});

test("product SMS reads and writes also fail closed on bundle ACLs", () => {
  const route = source("../app/api/commerce/products/[id]/sms/route.ts");
  assert.match(route, /canViewEntity\(user!, context\)/);
  assert.equal((route.match(/canAccessEntity\(user!, "edit"/g) || []).length, 2);
  assert.match(route, /context\.bundleMismatch/);
});

test("post trash and force delete require delete ACL and hard delete removes model children transactionally", () => {
  const posts = source("../lib/api-posts.ts");
  const deletion = exportedFunction(posts, "handleDelete");
  assert.match(deletion, /canAccessEntity\(user!, "delete"/);
  assert.match(deletion, /hardDeletePost\(id\)/);
  const hardDelete = exportedFunction(posts, "hardDeletePost");
  assert.match(hardDelete, /withTransaction/);
  const fields = hardDelete.indexOf("DELETE FROM model_field_values");
  const bundles = hardDelete.indexOf("DELETE FROM model_entity_bundles");
  const parent = hardDelete.indexOf("deletePost(id)");
  assert.ok(fields >= 0 && bundles > fields && parent > bundles);
});

test("translation writes use the moderation-aware save path instead of direct live publication", () => {
  const translations = source("../lib/translations.ts");
  const save = exportedFunction(translations, "savePostTranslationUpdate");
  assert.match(save, /withTransaction/);
  assert.match(save, /SELECT id FROM posts WHERE id=\$1 FOR UPDATE/);
  assert.match(save, /lockTranslationConfiguration\(/);
  assert.match(save, /canEditTranslationTarget\(user, latest, context\)/);
  assert.match(save, /workflowForContext\(context\)/);
  assert.match(save, /saveTranslationWorkingRevision\(/);
  assert.match(save, /updatePost\(latest\.id, input\)/);
  assert.match(save, /!canPublish\(user\)/);

  const machine = source("../lib/machine-translation.ts");
  assert.match(machine, /import\s*\{[^}]*\bcreateTranslation\b[^}]*\}\s*from\s*["']\.\/translations["']/);
  assert.doesNotMatch(machine, /import\s*\{[^}]*\bupdatePost\b[^}]*\}\s*from\s*["']\.\/posts["']/);
  assert.match(machine, /await createTranslation\(sourceId, targetLang, user/);
  assert.match(machine, /copySeo: false/);
  assert.match(machine, /savePostTranslationUpdate\(targetPost, user/);
  const importPath = source("../lib/translation-import.ts");
  assert.doesNotMatch(importPath, /import\s*\{[^}]*\bupdatePost\b[^}]*\}\s*from\s*["']\.\/posts["']/);
  assert.match(importPath, /savePostTranslationUpdate\(targetPost, user, patch, edit\.meta/);
});

test("translation creation, duplication, and synchronization authorize under row and configuration locks", () => {
  const translations = source("../lib/translations.ts");
  const authorize = exportedFunction(translations, "authorizeTranslation");
  assert.match(authorize, /canEditTranslationTarget\(user, source, sourceContext\)/);
  const create = exportedFunction(translations, "createTranslation");
  assert.match(create, /withTransaction/);
  assert.match(create, /SELECT id FROM posts WHERE id=\$1 FOR UPDATE/);
  assert.match(create, /lockTranslationConfiguration\(/);
  assert.ok(create.indexOf("lockTranslationConfiguration(") < create.indexOf("authorizeTranslation("));
  assert.match(create, /copySeo !== false/);
  const duplicate = exportedFunction(translations, "duplicatePost");
  assert.match(duplicate, /withTransaction/);
  assert.match(duplicate, /FROM posts WHERE id=\$1 FOR UPDATE/);
  assert.match(duplicate, /assertTranslationCreateAccess\(user, sourceContext\)/);
  const sync = exportedFunction(translations, "syncTranslations");
  assert.match(sync, /withTransaction/);
  assert.match(sync, /SELECT id FROM posts WHERE id=\$1 FOR UPDATE/);
  assert.match(sync, /savePostTranslationUpdate\(/);
});

test("post management lists paginate in SQL and writes lock entity and moderation configuration", () => {
  const posts = source("../lib/api-posts.ts");
  const list = exportedFunction(posts, "handleList");
  assert.match(list, /viewer: u \?\? null/);
  assert.match(list, /Math\.min\(100,/);
  assert.doesNotMatch(list, /Number\.MAX_SAFE_INTEGER|readable\.slice/);
  for (const name of ["handlePatch", "handleDelete"]) {
    const handler = exportedFunction(posts, name);
    assert.match(handler, /withTransaction/, name);
    assert.match(handler, /FROM posts WHERE id=\$1 FOR UPDATE/, name);
    assert.match(handler, /FROM model_content_types WHERE id=\$1 FOR UPDATE/, name);
  }
  const create = exportedFunction(posts, "handleCreate");
  assert.match(create, /withTransaction/);
  assert.match(create, /FROM model_content_types WHERE id=\$1 FOR UPDATE/);
  assert.match(create, /FROM model_workflows WHERE id=\$1 FOR UPDATE/);
  assert.ok(create.indexOf("FOR UPDATE") < create.indexOf("createPost("));
  const patch = exportedFunction(posts, "handlePatch");
  assert.match(patch, /FROM model_workflows WHERE id=\$1 FOR UPDATE/);
  assert.match(patch, /moderationView\("posts", id, context\.contentTypeId/);
  assert.match(patch, /saveWorkingRevision\("posts", id/);
  assert.ok(patch.indexOf("moderationView(") < patch.indexOf("saveWorkingRevision("));
});

test("translation sibling listings and moderation HTTP failures preserve ACL boundaries", () => {
  const route = source("../app/api/content/translations/route.ts");
  const list = exportedFunction(route, "GET");
  assert.match(list, /getPostTranslations\(postId, user!\)/);
  assert.match(list, /canViewEntity\(user!, context\)/);
  assert.match(list, /parseAccessRules\(context\.contentType\.access\)\.configured/);
  const transition = source("../app/api/modeling/moderation/[entityTable]/[entityId]/transition/route.ts");
  assert.match(transition, /not found/i);
  assert.match(transition, /forbidden\|permission/i);
  assert.match(transition, /\? 403/);
  assert.match(transition, /\? 404/);
});
