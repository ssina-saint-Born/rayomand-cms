import assert from "node:assert/strict";
import test from "node:test";
import { analyzeDiscoveryContent } from "../lib/discovery/analysis/analyzer";
import { hashPassword, verifyPassword } from "../lib/password";
import { validateProfilePatch } from "../lib/discovery/service";
import { buildDiscoveryGraph } from "../lib/discovery/structured-data/graph";
import { DISCOVERY_SETTINGS_DEFAULTS } from "../lib/discovery/types";

test("inclusive-language analysis flags repeated non-inclusive terms in English and Persian", () => {
  const english = analyzeDiscoveryContent({
    title: "Team guide",
    content: "<p>Chairman and manpower were discussed. The handicapped employees were supported.</p>",
    keyphrase: "team guide",
    language: "en",
  });
  assert.ok(english.inclusive_score < 100);
  assert.ok(english.assessments.some((item) => item.id === "inclusive-he or she"));
  assert.ok(english.assessments.some((item) => item.id === "inclusive-disability"));

  const persian = analyzeDiscoveryContent({
    title: "راهنمای تیم",
    content: "<p>معلولان و سالمندان در این راهنما مورد بحث قرار میگیرند.</p>",
    keyphrase: "راهنما",
    language: "fa",
  });
  assert.ok(persian.inclusive_score < 100);
  assert.ok(persian.assessments.some((item) => item.id === "inclusive-disability"));
  assert.ok(persian.assessments.some((item) => item.id === "inclusive-age"));
});

test("distribution, consecutive sentences, complexity, and alignment mirror source thresholds", () => {
  const repeated = Array.from({ length: 20 }, (_, index) => `دوباره دوباره دوباره جملهٔ شمارهٔ ${index} دربارهٔ کلیدواژه است.`).join(" ");
  const result = analyzeDiscoveryContent({
    title: "راهنمای کلیدواژه",
    content: `<p style="text-align:center">${repeated}</p>`,
    keyphrase: "کلیدواژه",
    synonyms: ["واژه کلیدی"],
    language: "fa",
    alignment: "center",
  });
  const find = (id: string) => result.assessments.find((item) => item.id === id);
  assert.equal(find("consecutive-sentences")?.severity, "bad");
  assert.equal(find("text-alignment")?.severity, "bad");
  assert.ok(["good", "ok"].includes(find("word-complexity")?.severity || ""));
  assert.ok(result.metrics.complex_percentage >= 0);
  assert.ok((find("keyphrase-distribution")?.score ?? 0) > 0);
  assert.ok(result.metrics.consecutive_sentence_groups >= 1);
  assert.ok(result.preview.social.facebook.title.length > 0);
  assert.equal(result.preview.social.twitter.card, "summary_large_image");
});

test("synonyms count as keyphrase matches in all keyphrase checks", () => {
  const result = analyzeDiscoveryContent({
    title: "Team guide",
    content: "<p>The team guide explains everything. A related phrase appears here.</p><h2>Another section</h2><p>More details for readers.</p>",
    meta_description: "A related phrase in the description.",
    slug: "team-guide",
    keyphrase: "team guide",
    synonyms: ["related phrase"],
    language: "en",
  });
  const find = (id: string) => result.assessments.find((item) => item.id === id);
  assert.equal(find("keyphrase-introduction")?.severity, "good");
  assert.equal(find("meta-description-keyphrase")?.severity, "good");
  assert.equal(find("keyphrase-density")?.severity === "bad", false);
});

test("previously used keyphrase scores follow 0/1/multiple usage rules", () => {
  const input = {
    title: "Fresh keyphrase",
    content: "<p>Content about fresh keyphrase.</p>",
    keyphrase: "fresh keyphrase",
    language: "en",
  };
  assert.equal(analyzeDiscoveryContent(input).assessments.find((item) => item.id === "previously-used-keyphrase")?.severity, "good");
  assert.equal(analyzeDiscoveryContent({ ...input, used_keyphrase_counts: { "fresh keyphrase": 1 } }).assessments.find((item) => item.id === "previously-used-keyphrase")?.severity, "ok");
  assert.equal(analyzeDiscoveryContent({ ...input, used_keyphrase_counts: { "fresh keyphrase": 3 } }).assessments.find((item) => item.id === "previously-used-keyphrase")?.severity, "bad");
});

test("source parity assessments cover title, lists, alt coverage and function-only keyphrases", () => {
  const result = analyzeDiscoveryContent({
    title: "Guide",
    content: "<p>Text about the topic.</p><ul><li>First point</li></ul><img src='/a.png' alt=''><img src='/b.png' alt='Topic chart'>",
    keyphrase: "و در",
    synonyms: [],
    language: "fa",
  });
  const ids = result.assessments.map((item) => item.id);
  for (const id of ["text-title", "lists-presence", "image-alt-tags", "function-words-keyphrase"]) assert(ids.includes(id), "Missing " + id);
  assert.equal(result.assessments.find((item) => item.id === "function-words-keyphrase")?.severity, "bad");
  assert.equal(result.assessments.find((item) => item.id === "lists-presence")?.severity, "good");
  assert.equal(result.assessments.find((item) => item.id === "image-alt-tags")?.severity, "bad");
});

test("content password hashes are salted and verifiable", () => {
  const first = hashPassword("rayomand-secret");
  const second = hashPassword("rayomand-secret");
  assert.notEqual(first, second);
  assert.ok(verifyPassword("rayomand-secret", first));
  assert.ok(verifyPassword("rayomand-secret", second));
  assert.ok(!verifyPassword("wrong-secret", first));
});

test("password-protected pages omit article nodes from the discovery graph", () => {
  const graph = buildDiscoveryGraph({
    origin: "https://example.com",
    path: "https://example.com/read/locked",
    canonical: "https://example.com/read/locked",
    title: "Locked",
    description: "Locked",
    locale: "en",
    type: "article",
    passwordProtected: true,
    blocks: [{ id: "faq", type: "faq", attrs: { items: [{ question: "Question", answer: "Answer" }] } }] as any,
  }, DISCOVERY_SETTINGS_DEFAULTS, { site_title: "Test site" } as any);
  const types = graph["@graph"].map((node: any) => node["@type"]);
  assert.ok(!types.includes("Article"));
  assert.ok(!types.includes("FAQPage"));
  assert.ok(types.includes("WebPage"));
});

test("profile validation accepts cornerstone and advanced robot settings", () => {
  const patch = validateProfilePatch({
    seo_title: "A title",
    meta_description: "A description",
    robots_index: "noindex",
    robots_follow: false,
    robots_advanced: { nosnippet: true },
    cornerstone: true,
    stale_after_days: 90,
    schema_json: { "@type": "WebPage" },
  });
  assert.equal(patch.cornerstone, true);
  assert.equal(patch.robots_advanced?.nosnippet, true);
  assert.equal(patch.robots_index, "noindex");
});
