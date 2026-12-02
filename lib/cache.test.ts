import assert from "node:assert/strict";
import test from "node:test";
import {
  CACHE_MAX_AGE,
  cacheContextTags,
  cachePolicy,
  configCacheContext,
  entityCacheContext,
  entityCacheTag,
  entityTypeCacheTag,
  layoutCacheTag,
  localeCacheTag,
  viewCacheTag,
} from "./cache";

test("cache tags encode locale, entity, config, view and layout contexts", () => {
  assert.equal(localeCacheTag("fa"), "cms:v1:locale:fa");
  assert.equal(entityTypeCacheTag("post"), "cms:v1:entity-type:post");
  assert.equal(entityTypeCacheTag("post", "fa"), "cms:v1:entity-type:fa:post");
  assert.equal(entityCacheTag("fa", "post", 42), "cms:v1:entity-type:fa:post:id:42");
  assert.equal(viewCacheTag("fa", 7), "cms:v1:view:fa:7");
  assert.equal(layoutCacheTag("fa", "home"), "cms:v1:layout:fa:home");
  assert.deepEqual(entityCacheContext("fa", "post", 42), { locale: "fa", entityType: "post", entityId: 42 });
  assert.deepEqual(configCacheContext("fa", "modeling"), { locale: "fa", scope: "modeling" });
});

test("context tags include coarse namespaces and deduplicate", () => {
  const tags = cacheContextTags({ locale: "fa", entityType: "post", entityId: 42, config: "modeling", view: 7, layout: 8 });
  assert.ok(tags.includes("cms:v1:config"));
  assert.ok(tags.includes("cms:v1:config:fa:modeling"));
  assert.ok(tags.includes("cms:v1:view"));
  assert.ok(tags.includes("cms:v1:layout"));
  assert.equal(new Set(tags).size, tags.length);
});

test("cache policies separate public max-age from private no-store", () => {
  const config = cachePolicy(configCacheContext("fa"));
  assert.equal(config.maxAge, CACHE_MAX_AGE.config);
  assert.match(config.cacheControl, /^public, max-age=60,/);
  const entity = cachePolicy(entityCacheContext("fa", "post", 1));
  assert.equal(entity.maxAge, CACHE_MAX_AGE.entity);
  const privatePolicy = cachePolicy({ ...entity, visibility: "private" });
  assert.deepEqual({ maxAge: privatePolicy.maxAge, staleWhileRevalidate: privatePolicy.staleWhileRevalidate, cacheControl: privatePolicy.cacheControl }, {
    maxAge: 0,
    staleWhileRevalidate: 0,
    cacheControl: "private, no-store",
  });
});

test("view contexts retain entity tags for content invalidation", () => {
  const tags = cacheContextTags({ locale: "fa", viewId: 7, entityType: "posts", visibility: "public" });
  assert.ok(tags.includes("cms:v1:entity-type:posts"));
  assert.ok(tags.includes("cms:v1:entity-type:fa:posts"));
  assert.ok(tags.includes("cms:v1:view:fa:7"));
  const policy = cachePolicy({ locale: "fa", viewId: 7, entityType: "posts", visibility: "private" });
  assert.equal(policy.cacheControl, "private, no-store");
});

test("invalid tag components are rejected before Next cache execution", () => {
  assert.throws(() => localeCacheTag("fa\ninvalid"), /Invalid cache locale/);
  assert.throws(() => entityCacheTag("fa", "post", 0), /Invalid cache entity id/);
  assert.throws(() => cacheContextTags({ view: 1 }), /requires a locale/);
});
