import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SUGGESTION_LIMIT,
  MAX_DISCOVERY_TEXT_CHARACTERS,
  buildTfIdfModel,
  cosineSimilarity,
  dotProduct,
  extractProminentTerms,
  isOrphan,
  isOrphanCandidate,
  isStaleCornerstone,
  normalizeDiscoveryTerm,
  rankDiscoveryCandidates,
  vectorMagnitude,
} from "../lib/discovery/links/scoring";

test("Persian and Arabic terms normalize and stem to the same prominent word", () => {
  const terms = extractProminentTerms({
    title: "کتاب‌های مهم",
    content: "<p>كِتَابها، کتاب‌های و روایت‌های تازه</p>",
    seo_title: "کتاب‌های تازه",
  });
  const book = terms.find((item) => item.term === "کتاب");
  assert.ok(book);
  assert.equal(book.count, 6);
  assert.ok(book.weight > 0 && book.weight <= 1);
  assert.equal(normalizeDiscoveryTerm("كِتَاب"), "کتاب");
  assert.equal(normalizeDiscoveryTerm("کتاب‌ها"), "کتاب");
  assert.equal(normalizeDiscoveryTerm("کتابهای"), "کتاب");
  assert.ok(!terms.some((item) => /[يَُِ]/.test(item.term)));
});

test("prominent extraction keeps floating weights and basic English stems", () => {
  const terms = extractProminentTerms({ title: "Books", content: "A book and books about cats." });
  assert.ok(terms.some((item) => item.term === "book" && item.count === 5));
  assert.ok(terms.some((item) => item.term === "cat"));
  assert.ok(terms.every((item) => typeof item.weight === "number" && Number.isFinite(item.weight)));
  assert.throws(() => extractProminentTerms({ content: "x".repeat(MAX_DISCOVERY_TEXT_CHARACTERS + 1) }), /too large/);
});

test("TF-IDF uses dot products and cosine normalization", () => {
  const documents = [
    extractProminentTerms({ content: "cat cat dog" }),
    extractProminentTerms({ content: "cat bird" }),
    extractProminentTerms({ content: "fish" }),
  ];
  const model = buildTfIdfModel(documents);
  assert.equal(model.document_count, 3);
  assert.equal(model.document_frequency.get("cat"), 2);
  assert.ok(dotProduct(model.vectors[0], model.vectors[0]) > 0);
  assert.equal(vectorMagnitude(model.vectors[0]) > 0, true);
  assert.equal(cosineSimilarity(model.vectors[0], model.vectors[0]), 1);
  assert.equal(cosineSimilarity(model.vectors[0], model.vectors[2]), 0);
  assert.ok(cosineSimilarity(model.vectors[0], model.vectors[1]) > 0);
  assert.ok(cosineSimilarity(model.vectors[0], model.vectors[1]) < 1);
});

test("empty graphs produce no vectors or suggestions", () => {
  const model = buildTfIdfModel([]);
  assert.deepEqual(model.vectors, []);
  assert.equal(model.idf.size, 0);
  assert.equal(cosineSimilarity(model.idf, model.idf), 0);
  assert.deepEqual(rankDiscoveryCandidates([]), []);
});

test("suggestions are cornerstone-first and default to five stable results", () => {
  const candidates = Array.from({ length: 7 }, (_, index) => ({
    id: index + 1,
    cornerstone: index === 6,
    score: index === 6 ? 0.01 : 1 - index / 10,
  }));
  const ranked = rankDiscoveryCandidates(candidates);
  assert.equal(ranked.length, DEFAULT_SUGGESTION_LIMIT);
  assert.equal(ranked[0].id, 7);
  assert.deepEqual(ranked.slice(1).map((item) => item.id), [1, 2, 3, 4]);
  const ties = rankDiscoveryCandidates([
    { id: 1, cornerstone: false, score: 0.5 },
    { id: 2, cornerstone: false, score: 0.5 },
  ]);
  assert.deepEqual(ties.map((item) => item.id), [1, 2]);
});

test("orphan candidates allow zero to two links while the orphan filter requires zero", () => {
  for (const count of [null, undefined, 0, 1, 2]) assert.equal(isOrphanCandidate(count), true);
  assert.equal(isOrphanCandidate(3), false);
  for (const count of [null, undefined, 0]) assert.equal(isOrphan(count), true);
  for (const count of [1, 2, 3]) assert.equal(isOrphan(count), false);
});

test("cornerstones become stale after the configured six-month default", () => {
  const current = Date.parse("2026-11-15T00:00:00.000Z");
  const profile = { cornerstone: true, updated_at: "2026-05-19T00:00:00.000Z", stale_after_days: 180 };
  assert.equal(isStaleCornerstone(profile, current), true);
  assert.equal(isStaleCornerstone({ ...profile, cornerstone: false }, current), false);
  assert.equal(isStaleCornerstone({ ...profile, updated_at: "2026-06-01T00:00:00.000Z" }, current), false);
  assert.equal(isStaleCornerstone({ cornerstone: true, updated_at: "2026-10-01T00:00:00.000Z", stale_after_days: 30 }, current), true);
});
