import assert from "node:assert/strict";
import test from "node:test";
import { BLOCK_DEFS, newBlock } from "./block-defs";
import { buildDiscoveryGraph } from "./discovery/structured-data/graph";
import {
  STRUCTURED_BLOCK_TYPES, countWords, estimateReadingMinutes, formatIsoDuration,
  isIsoDuration, locationMapUrl, normalizeLocation, redactRelatedEntityRows, safeWebUrl,
  structuredBlockPlainText,
  validateStructuredBlock, validateStructuredBlockAttrs, validateStructuredBlocks,
  videoEmbedUrl,
} from "./structured-blocks";
import type { Block } from "./types";

function block(type: string, attrs: Record<string, unknown>): Block {
  return { id: `blk_${type}`, type, attrs };
}

test("native structured block defaults satisfy their schemas", () => {
  for (const type of STRUCTURED_BLOCK_TYPES) {
    const definition = BLOCK_DEFS.find((item) => item.type === type);
    assert.ok(definition, `missing ${type} definition`);
    const created = newBlock(type);
    assert.equal(created.type, type);
    assert.deepEqual(validateStructuredBlock(created), [], type);
  }
});

test("FAQ and How-to validation checks repeatable row shapes, duration, and image URLs", () => {
  assert.deepEqual(validateStructuredBlock(block("faq", {
    title: "Questions", items: [{ question: "Why?", answer: "Because." }],
  })), []);
  assert.deepEqual(validateStructuredBlock(block("howto", {
    title: "Build", description: "A guide", duration: "PT30M",
    steps: [{ title: "Prepare", text: "Gather tools.", image: "https://example.com/tools.jpg" }],
  })), []);
  assert.match(validateStructuredBlock(block("faq", { items: [{ question: 1, answer: "Answer" }] })).join(" "), /question must be text/);
  assert.match(validateStructuredBlock(block("howto", { duration: "30 minutes", steps: [] })).join(" "), /ISO 8601/);
  assert.match(validateStructuredBlock(block("howto", { steps: [{ title: "Step", text: "Text", image: "javascript:alert(1)" }] })).join(" "), /safe HTTP/);
  assert.equal(isIsoDuration("P1DT2H"), true);
  assert.equal(isIsoDuration("PT"), false);
  assert.equal(formatIsoDuration("PT30M"), "30 minutes");
});

test("related rows accept safe links and entity ids but reject executable or malformed URLs", () => {
  assert.deepEqual(validateStructuredBlock(block("related", { items: [
    { kind: "entity", entity_type: "page", entity_id: 12, title: "Stored label" },
    { kind: "link", title: "Guide", url: "/read/guide" },
  ] })), []);
  for (const url of [
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", "jav&#x61;script:alert(1)",
    "java&#9;script:alert(1)", "javascript&colon;alert(1)",
    "%6a%61%76%61%73%63%72%69%70%74%3aalert(1)", "data:text/html,<script>alert(1)</script>",
    "mailto:hello@example.com", "//example.com/network-path",
  ]) {
    assert.equal(safeWebUrl(url), null, url);
    assert.match(validateStructuredBlock(block("related", { items: [{ kind: "link", title: "Unsafe", url }] })).join(" "), /safe HTTP/, url);
  }
  assert.equal(safeWebUrl("https://example.com/guide"), "https://example.com/guide");
  assert.equal(safeWebUrl("/read/guide"), "/read/guide");
  assert.match(validateStructuredBlock(block("related", { items: [{ kind: "entity", entity_type: "product", entity_id: 1 }] })).join(" "), /invalid entity type/);
  assert.match(validateStructuredBlock(block("related", { items: [{ kind: "entity", entity_type: "post", entity_id: 0 }] })).join(" "), /invalid entity id/);
});

test("video embeds are HTTPS provider URLs with accessible title validation", () => {
  const youtube = videoEmbedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(youtube?.provider, "YouTube");
  assert.equal(youtube?.src, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0");
  assert.equal(videoEmbedUrl("https://youtu.be/dQw4w9WgXcQ")?.src, youtube?.src);
  assert.equal(videoEmbedUrl("https://vimeo.com/123456")?.src, "https://player.vimeo.com/video/123456?dnt=1");
  for (const url of [
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://example.com/embed/anything",
    "https://www.youtube.com/watch?v=short",
    "https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ",
    "javascript:alert(1)",
  ]) assert.equal(videoEmbedUrl(url), null, url);
  assert.deepEqual(validateStructuredBlock(block("video", { title: "Accessible title", url: "https://youtu.be/dQw4w9WgXcQ", caption: "Caption" })), []);
  assert.deepEqual(validateStructuredBlock(block("video", { title: "Direct video", url: "https://example.com/video.mp4" })), []);
  assert.match(validateStructuredBlock(block("video", { title: "", url: "https://youtu.be/dQw4w9WgXcQ" })).join(" "), /title is required/);
  assert.match(validateStructuredBlock(block("video", { title: "Title", url: "http://example.com/video" })).join(" "), /valid HTTPS/);
});

test("location validation requires a complete address and valid paired coordinates", () => {
  const valid = {
    name: "Studio", address: "10 Main Street", locality: "Town", region: "Region",
    postal_code: "12345", country: "Country", latitude: "40.5", longitude: "-73.2",
  };
  const location = normalizeLocation(valid);
  assert.ok(location);
  assert.equal(location.latitude, 40.5);
  assert.match(locationMapUrl(location), /^https:\/\/www\.openstreetmap\.org\/\?mlat=40\.5&mlon=-73\.2/);
  assert.deepEqual(validateStructuredBlock(block("location", valid)), []);
  assert.match(validateStructuredBlock(block("location", { ...valid, name: "" })).join(" "), /provide a name, address/);
  assert.match(validateStructuredBlock(block("location", { ...valid, longitude: "" })).join(" "), /both valid coordinates/);
  assert.match(validateStructuredBlock(block("location", { ...valid, latitude: "91" })).join(" "), /both valid coordinates/);
  assert.match(validateStructuredBlock(block("location", { ...valid, latitude: "0x10" })).join(" "), /both valid coordinates/);
  assert.equal(normalizeLocation({ ...valid, longitude: "181" }), null);
  const blankCoordinates = normalizeLocation({ ...valid, latitude: " ", longitude: " " });
  assert.ok(blankCoordinates);
  assert.equal(blankCoordinates.latitude, null);
  const addressOnly = normalizeLocation({ ...valid, latitude: "", longitude: "" });
  assert.ok(addressOnly);
  assert.match(locationMapUrl(addressOnly), /^https:\/\/www\.openstreetmap\.org\/search\?query=/);
});

test("reading time is derived from word count and never from a stored fixed value", () => {
  assert.equal(countWords(""), 0);
  assert.equal(countWords(" one  two\nthree "), 3);
  assert.equal(estimateReadingMinutes(""), 0);
  assert.equal(estimateReadingMinutes(Array(200).fill("word").join(" ")), 1);
  assert.equal(estimateReadingMinutes(Array(201).fill("word").join(" ")), 2);
  assert.equal(estimateReadingMinutes(Array(200).fill("word").join(" "), 100), 2);
  assert.deepEqual(validateStructuredBlock(block("reading_time", { minutes: 999 })), []);
});

test("structured plain text includes authored copy but excludes unresolved entity labels", () => {
  const text = structuredBlockPlainText(block("related", { items: [
    { kind: "entity", entity_type: "page", entity_id: 8, title: "Private stored label" },
    { kind: "link", title: "Public guide", url: "/read/guide" },
  ] }));
  assert.equal(text, "Public guide");
  assert.equal(structuredBlockPlainText(block("faq", { title: "FAQ heading", items: [{ question: "Question", answer: "Answer" }] })), "FAQ heading Question Answer");
  assert.equal(structuredBlockPlainText(block("related", { title: "Related heading", items: [{ kind: "link", title: "Guide", url: "/guide" }] })), "Related heading Guide");
  assert.equal(structuredBlockPlainText(block("howto", { title: "Guide", description: "Intro", steps: [{ title: "Step", text: "Details" }] })), "Guide Intro Step Details");
});

test("public block redaction removes cached entity labels without mutating editor content", () => {
  const original = block("related", { title: "Related", items: [
    { kind: "entity", entity_type: "page", entity_id: 8, title: "Private stored label", url: "https://private.example.com" },
    { kind: "link", title: "Public guide", url: "/read/guide" },
  ] });
  const redacted = redactRelatedEntityRows([original]);
  assert.deepEqual(redacted[0].attrs.items, [
    { kind: "entity", entity_type: "page", entity_id: 8 },
    { kind: "link", title: "Public guide", url: "/read/guide" },
  ]);
  assert.equal((original.attrs.items as any[])[0].title, "Private stored label");
});

test("Discovery graph retains FAQ/How-to data while omitting unsafe images and invalid durations", () => {
  const graph = buildDiscoveryGraph({
    origin: "https://example.com", path: "/read/guide", title: "Guide", type: "article",
    blocks: [
      block("faq", { items: [{ question: "Question?", answer: "Answer." }] }),
      block("howto", {
        title: "Guide", duration: "PT30M", steps: [
          { title: "Safe", text: "Details", image: "/uploads/step.png" },
          { title: "Unsafe", text: "Details", image: "javascript:alert(1)" },
        ],
      }),
      block("howto", { title: "Invalid duration", duration: "30 minutes", steps: [{ title: "Step", text: "Text" }] }),
    ],
  }, {
    site_representation: "organization",
    organization: { name: "Organization", founders: [], employees: [], identifiers: [], policies: {} },
  } as any, { site_title: "Site", social_profiles: "" } as any);
  const faq = graph["@graph"].find((node: any) => node["@type"] === "FAQPage");
  assert.equal(faq.mainEntity[0].name, "Question?");
  const howtos = graph["@graph"].filter((node: any) => node["@type"] === "HowTo");
  assert.equal(howtos.length, 2);
  assert.equal(howtos[0].totalTime, "PT30M");
  assert.equal(howtos[0].step[0].image, "https://example.com/uploads/step.png");
  assert.equal(howtos[0].step[1].image, undefined);
  assert.equal(howtos[1].totalTime, undefined);
});

test("block validation reports row positions and rejects malformed structured attrs", () => {
  assert.deepEqual(validateStructuredBlockAttrs("paragraph", null), []);
  assert.deepEqual(validateStructuredBlocks({}), ["Content blocks must be an array."]);
  assert.deepEqual(validateStructuredBlock({ id: "video", type: "video", attrs: null }), ["Block attrs must be an object."]);
  const errors = validateStructuredBlocks([
    block("paragraph", { text: "ok" }),
    block("video", { title: "Title", url: "javascript:alert(1)" }),
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^Block 2: Video:/);
});
