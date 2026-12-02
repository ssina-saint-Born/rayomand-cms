import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { blocksToPlainText, RenderBlocks, sanitizeHtml } from "../lib/blocks";
import type { ResolvedBlockLinks } from "../lib/structured-blocks";
import type { LayoutDefinition, LayoutRegion } from "../lib/modeling/layouts";
import type { Block } from "../lib/types";

function render(blocks: Block[], layouts: LayoutDefinition[] = [], options: { resolvedLinks?: ResolvedBlockLinks; title?: string } = {}): string {
  return renderToStaticMarkup(React.createElement(RenderBlocks, { blocks, layouts, ...options }));
}

function count(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

function hasEventAttribute(markup: string): boolean {
  return (markup.match(/<[^>]*>/g) || []).some((tag) => {
    const outsideQuotedValues = tag.replace(/"[^"]*"|'[^']*'/g, "");
    return /\son[a-z0-9_-]+\s*=/i.test(outsideQuotedValues);
  });
}

function layout(id: number, machineName: string, regions: LayoutRegion[]): LayoutDefinition {
  return { id, machine_name: machineName, label: machineName, description: "", regions, created_at: "", updated_at: "" };
}

const xssPayloads = [
  '<script>alert(1)</script><p>Safe text</p>',
  '<img src=x onerror=alert(1)>',
  '<img src="safe.png" ONLOAD="alert(1)" onmouseover=alert(2)>',
  '<a href="jav&#x61;script:alert(1)">click</a>',
  '<a href="java&#9;script:alert(1)">click</a>',
  '<a href="javascript&colon;alert(1)">click</a>',
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">click</a>',
  '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe><object data="x"></object><embed src="x">',
  '<form action="https://example.com"><input autofocus onfocus=alert(1)></form>',
  '<svg><g/onload=alert(1)//<p>',
  '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)>">',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<div><style>@import "https://example.com/x.css";</style><p>text</p></div>',
];

test("custom HTML uses parser-based allowlisting against handlers, schemes, and mutation XSS", () => {
  for (const payload of xssPayloads) {
    const clean = sanitizeHtml(payload);
    assert.doesNotMatch(clean, /<\s*(script|style|iframe|object|embed|form|input|svg|math|noscript)\b/i, payload);
    assert.equal(hasEventAttribute(clean), false, payload);
    assert.doesNotMatch(clean, /\b(?:href|src|srcdoc)\s*=\s*["']?\s*(?:javascript|vbscript|data):/i, payload);
    const markup = render([{ id: "html", type: "html", attrs: { html: payload } }]);
    assert.doesNotMatch(markup, /<\s*(script|style|iframe|object|embed|form|input|svg|math|noscript)\b/i, payload);
    assert.equal(hasEventAttribute(markup), false, payload);
  }
});

test("custom HTML keeps safe formatting, links, and images", () => {
  const clean = sanitizeHtml('<h2>Heading</h2><p><strong>Safe</strong> <a href="/docs">Docs</a><img src="https://example.com/image.png" alt="Example"></p>');
  assert.match(clean, /<h2>Heading<\/h2>/);
  assert.match(clean, /<strong>Safe<\/strong>/);
  assert.match(clean, /<a href="\/docs">Docs<\/a>/);
  assert.match(clean, /<img src="https:\/\/example\.com\/image\.png" alt="Example"\s*\/?>/);
});

test("button, embed, image, gallery, and cover URLs reject executable or obfuscated schemes", () => {
  const payloads = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "jav&#x61;script:alert(1)",
    "java&#9;script:alert(1)",
    "javascript&colon;alert(1)",
    "%6a%61%76%61%73%63%72%69%70%74%3aalert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "//example.com/network-path",
  ];
  for (const url of payloads) {
    const markup = render([
      { id: "button", type: "buttons", attrs: { buttons: [{ text: "Click", url }] } },
      { id: "embed", type: "embed", attrs: { url } },
      { id: "image", type: "image", attrs: { url, alt: "Image" } },
      { id: "gallery", type: "gallery", attrs: { images: [{ url, alt: "Gallery" }] } },
      { id: "cover", type: "cover", attrs: { url, text: "Cover" } },
    ]);
    assert.doesNotMatch(markup, /(?:href|src)=["'](?:javascript|vbscript|data):/i, url);
    assert.doesNotMatch(markup, /(?:href|src)=["']\/\//i, url);
    assert.doesNotMatch(markup, /style="[^"]*(?:javascript|vbscript|data):/i, url);
    assert.match(markup, /class="rm-button" href="#"/, url);
    assert.doesNotMatch(markup, /class="rm-embed"/, url);
    assert.doesNotMatch(markup, /<img[^>]*\bsrc=/i, url);
    assert.doesNotMatch(markup, /class="rm-cover" style=/i, url);
  }
});

test("safe web, relative, telephone, mail, and private-media URLs still render", () => {
  const markup = render([
    { id: "buttons", type: "buttons", attrs: { buttons: [
      { text: "Web", url: "https://example.com/path" },
      { text: "Relative", url: "/docs" },
      { text: "Mail", url: "mailto:hello@example.com" },
      { text: "Phone", url: "tel:+1234" },
    ] } },
    { id: "embed", type: "embed", attrs: { url: "https://example.com/watch" } },
    { id: "relative_embed", type: "embed", attrs: { url: "/watch" } },
    { id: "mail_embed", type: "embed", attrs: { url: "mailto:hello@example.com" } },
    { id: "phone_embed", type: "embed", attrs: { url: "tel:+1234" } },
    { id: "image", type: "image", attrs: { url: "/uploads/image.png", alt: "Image" } },
    { id: "private", type: "image", attrs: { media_id: 7, visibility: "private", url: "javascript:alert(1)", alt: "Private" } },
    { id: "gallery", type: "gallery", attrs: { images: [{ url: "https://example.com/gallery.png", alt: "Gallery" }] } },
    { id: "cover", type: "cover", attrs: { url: "/uploads/cover.png", text: "Cover" } },
  ]);
  assert.match(markup, /href="https:\/\/example\.com\/path"/);
  assert.match(markup, /href="\/docs"/);
  assert.match(markup, /href="mailto:hello@example\.com"/);
  assert.match(markup, /href="tel:\+1234"/);
  assert.equal(count(markup, 'class="rm-embed"'), 2);
  assert.match(markup, /href="\/watch"/);
  assert.equal(count(markup, 'href="mailto:hello@example.com"'), 1);
  assert.equal(count(markup, 'href="tel:+1234"'), 1);
  assert.match(markup, /src="\/uploads\/image\.png"/);
  assert.match(markup, /src="\/api\/content\/media\/7\/file"/);
  assert.match(markup, /src="https:\/\/example\.com\/gallery\.png"/);
  assert.match(markup, /\/uploads\/cover\.png/);
});

test("same-layout cross-region sections render acyclic reuse and independent siblings", () => {
  const shared = layout(11, "shared", [
    { id: "hero", machine_name: "hero", label: "Hero", blocks: [
      { id: "hero_text", type: "paragraph", attrs: { text: "Hero" } },
      { id: "hero_footer", type: "section", attrs: { layout_id: 11, machine_name: "shared", section_id: "footer", section_machine_name: "footer" } },
    ] },
    { id: "footer", machine_name: "footer", label: "Footer", blocks: [
      { id: "footer_text", type: "paragraph", attrs: { text: "Footer" } },
    ] },
  ]);
  const blocks: Block[] = [
    { id: "section_a", type: "section", attrs: { layout_id: 11, machine_name: "shared", section_id: "hero", section_machine_name: "hero" } },
    { id: "section_b", type: "section", attrs: { layout_id: 11, machine_name: "shared", section_id: "hero", section_machine_name: "hero" } },
    { id: "whole", type: "layout", attrs: { layout_id: 11, machine_name: "shared" } },
  ];
  const markup = render(blocks, [shared]);
  assert.equal(count(markup, ">Hero<"), 3);
  assert.equal(count(markup, ">Footer<"), 3);
  assert.equal(blocksToPlainText(blocks, [shared]), "Hero Footer Hero Footer Hero Footer");
});

test("section recursion stops direct, cross-layout, and mixed cycles without suppressing earlier regions", () => {
  const cyclic = layout(12, "cycle", [
    { id: "hero", machine_name: "hero", label: "Hero", blocks: [
      { id: "once", type: "paragraph", attrs: { text: "Once" } },
      { id: "to_footer", type: "section", attrs: { layout_id: 12, machine_name: "cycle", section_id: "footer", section_machine_name: "footer" } },
    ] },
    { id: "footer", machine_name: "footer", label: "Footer", blocks: [
      { id: "twice", type: "paragraph", attrs: { text: "Twice" } },
      { id: "back_to_hero", type: "section", attrs: { layout_id: 12, machine_name: "cycle", section_id: "hero", section_machine_name: "hero" } },
    ] },
  ]);
  const section: Block = { id: "start", type: "section", attrs: { layout_id: 12, machine_name: "cycle", section_id: "hero", section_machine_name: "hero" } };
  assert.equal(blocksToPlainText([section], [cyclic]), "Once Twice");
  const markup = render([section], [cyclic]);
  assert.equal(count(markup, ">Once<"), 1);
  assert.equal(count(markup, ">Twice<"), 1);

  const first = layout(13, "first", [
    { id: "main", machine_name: "main", label: "Main", blocks: [
      { id: "first_text", type: "paragraph", attrs: { text: "First" } },
      { id: "to_second", type: "section", attrs: { layout_id: 14, machine_name: "second", section_id: "main", section_machine_name: "main" } },
    ] },
  ]);
  const second = layout(14, "second", [
    { id: "main", machine_name: "main", label: "Main", blocks: [
      { id: "second_text", type: "paragraph", attrs: { text: "Second" } },
      { id: "back_to_first", type: "section", attrs: { layout_id: 13, machine_name: "first", section_id: "main", section_machine_name: "main" } },
    ] },
  ]);
  const crossLayout: Block = { id: "start_first", type: "section", attrs: { layout_id: 13, machine_name: "first", section_id: "main", section_machine_name: "main" } };
  assert.equal(blocksToPlainText([crossLayout], [first, second]), "First Second");

  const self = layout(15, "self", [
    { id: "main", machine_name: "main", label: "Main", blocks: [
      { id: "root_text", type: "paragraph", attrs: { text: "Root" } },
      { id: "self_layout", type: "layout", attrs: { layout_id: 15, machine_name: "self" } },
    ] },
  ]);
  const whole: Block = { id: "start_self", type: "layout", attrs: { layout_id: 15, machine_name: "self" } };
  assert.equal(blocksToPlainText([whole], [self]), "Root");
  assert.equal(count(render([whole], [self]), ">Root<"), 1);
  const sectionSelf: Block = { id: "start_self_section", type: "section", attrs: { layout_id: 15, machine_name: "self", section_id: "main", section_machine_name: "main" } };
  assert.equal(blocksToPlainText([sectionSelf], [self]), "Root");
  assert.equal(count(render([sectionSelf], [self]), ">Root<"), 1);

  const nestedFirst = layout(16, "nested_first", [
    { id: "main", machine_name: "main", label: "Main", blocks: [
      { id: "first_text", type: "paragraph", attrs: { text: "First" } },
      { id: "to_second_whole", type: "layout", attrs: { layout_id: 17, machine_name: "nested_second" } },
    ] },
  ]);
  const nestedSecond = layout(17, "nested_second", [
    { id: "main", machine_name: "main", label: "Main", blocks: [
      { id: "second_text", type: "paragraph", attrs: { text: "Second" } },
      { id: "back_to_first_section", type: "section", attrs: { layout_id: 16, machine_name: "nested_first", section_id: "main", section_machine_name: "main" } },
    ] },
  ]);
  const nestedWhole: Block = { id: "start_nested", type: "layout", attrs: { layout_id: 16, machine_name: "nested_first" } };
  assert.equal(blocksToPlainText([nestedWhole], [nestedFirst, nestedSecond]), "First Second");
  const nestedMarkup = render([nestedWhole], [nestedFirst, nestedSecond]);
  assert.equal(count(nestedMarkup, ">First<"), 1);
  assert.equal(count(nestedMarkup, ">Second<"), 1);
});

test("structured block text is escaped and only validated images render", () => {
  const payload = '<img src=x onerror=alert(1)> & "quoted"';
  const markup = render([
    { id: "faq", type: "faq", attrs: { title: payload, items: [{ question: payload, answer: "<script>alert(1)</script>Safe" }] } },
    { id: "howto", type: "howto", attrs: { title: payload, description: payload, duration: "PT30M", steps: [
      { title: payload, text: payload, image: "/uploads/step.png" },
      { title: "No image", text: "Details", image: "javascript:alert(1)" },
    ] } },
    { id: "related", type: "related", attrs: { title: payload, items: [{ kind: "link", title: payload, url: "/read/safe" }] } },
    { id: "video", type: "video", attrs: { title: payload, url: "https://youtu.be/dQw4w9WgXcQ", caption: payload } },
    { id: "location", type: "location", attrs: { name: payload, address: "10 Main Street", locality: "Town", country: "Country" } },
  ]);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(markup, /&lt;script&gt;alert\(1\)&lt;\/script&gt;Safe/);
  assert.doesNotMatch(markup, /<script\b/i);
  assert.doesNotMatch(markup, /<img src=x/i);
  assert.equal(hasEventAttribute(markup), false);
  assert.match(markup, /src="\/uploads\/step.png"/);
  assert.doesNotMatch(markup, /javascript:/i);
  assert.match(markup, /Duration: 30 minutes/);
});

test("related, video, and How-to URLs reject executable and obfuscated schemes", () => {
  const payloads = [
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", "jav&#x61;script:alert(1)",
    "java&#9;script:alert(1)", "javascript&colon;alert(1)",
    "%6a%61%76%61%73%63%72%69%70%74%3aalert(1)", "data:text/html,<script>alert(1)</script>",
    "//example.com/network-path",
  ];
  for (const url of payloads) {
    const markup = render([
      { id: "related", type: "related", attrs: { items: [{ kind: "link", title: "Unsafe", url }] } },
      { id: "video", type: "video", attrs: { title: "Unsafe video", url } },
      { id: "howto", type: "howto", attrs: { steps: [{ title: "Step", text: "Text", image: url }] } },
    ]);
    assert.doesNotMatch(markup, /(?:href|src)=["'](?:javascript|vbscript|data):/i, url);
    assert.doesNotMatch(markup, /(?:href|src)=["']\/\//i, url);
    assert.doesNotMatch(markup, /javascript:/i, url);
    assert.doesNotMatch(markup, /class="rm-related"/, url);
    assert.doesNotMatch(markup, /class="rm-video"/, url);
    assert.doesNotMatch(markup, /<img\b/i, url);
  }
});

test("video iframe sources are constructed from allowlisted HTTPS providers", () => {
  const markup = render([{ id: "video", type: "video", attrs: {
    title: 'Accessible <video>', url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", caption: "Caption & details",
  } }]);
  assert.match(markup, /<iframe/);
  assert.match(markup, /src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?rel=0"/);
  assert.match(markup, /title="Accessible &lt;video&gt;"/);
  assert.match(markup, /sandbox="allow-scripts allow-same-origin allow-presentation"/);
  assert.match(markup, /referrerpolicy="strict-origin-when-cross-origin"/i);
  assert.match(markup, /allowfullscreen/i);
  assert.doesNotMatch(markup, /srcdoc/i);
  assert.equal(hasEventAttribute(markup), false);
  assert.match(markup, /Caption &amp; details/);

  const arbitrary = render([{ id: "video", type: "video", attrs: {
    title: "External", url: "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
  } }]);
  assert.doesNotMatch(arbitrary, /<iframe/);
  assert.match(arbitrary, /href="https:\/\/www\.youtube\.com\.evil\.example\/watch\?v=dQw4w9WgXcQ"/);
});

test("unresolved entity references never fall back to stored private labels or URLs", () => {
  const blocks: Block[] = [{ id: "related", type: "related", attrs: { title: "Related", items: [
    { kind: "entity", entity_type: "page", entity_id: 77, title: "Secret private label", url: "https://private.example.com" },
    { kind: "link", title: "Public guide", url: "/read/guide" },
  ] } }];
  const unresolved = render(blocks, [], { resolvedLinks: { related: [null] } });
  assert.doesNotMatch(unresolved, /Secret private label/);
  assert.doesNotMatch(unresolved, /private\.example\.com/);
  assert.match(unresolved, /Public guide/);
  const noMap = render([{ id: "private", type: "related", attrs: { items: [
    { kind: "entity", entity_type: "post", entity_id: 77, title: "Secret private label", url: "/read/private" },
  ] } }]);
  assert.doesNotMatch(noMap, /Secret private label|rm-related|\/read\/private/);

  const publicLink = render(blocks, [], { resolvedLinks: { related: [{ title: "Published page", url: "/read/published" }, null] } });
  assert.match(publicLink, /Published page/);
  assert.doesNotMatch(publicLink, /Secret private label/);
});

test("reading time is automatic, includes the title, and ignores stored minute values", () => {
  const words = Array(201).fill("word").join(" ");
  const blocks: Block[] = [
    { id: "text", type: "paragraph", attrs: { text: words } },
    { id: "reading", type: "reading_time", attrs: { minutes: 999 } },
  ];
  assert.match(render(blocks), />2 min read</);
  assert.match(render([{ id: "text", type: "paragraph", attrs: { text: Array(199).fill("word").join(" ") } }, blocks[1]], [], { title: "Title" }), />1 min read</);
  assert.doesNotMatch(render(blocks), /999/);
  assert.equal(render([blocks[1]]), '<div class="rm-blocks"></div>');
});

test("location renders a structured escaped address and a generated safe map URL", () => {
  const markup = render([{ id: "location", type: "location", attrs: {
    name: "Studio <One>", address: "10 Main Street", locality: "Town", region: "Region", postal_code: "12345", country: "Country",
  } }]);
  assert.match(markup, /<address>/);
  assert.match(markup, /Studio &lt;One&gt;/);
  assert.match(markup, /Town, Region, 12345/);
  assert.doesNotMatch(markup, /TownCountry/);
  assert.match(markup, /href="https:\/\/www\.openstreetmap\.org\/search\?query=/);
  assert.doesNotMatch(markup, /javascript:/i);
});

test("layout reuse propagates resolved public links and one reading-time estimate", () => {
  const shared = layout(18, "structured", [{ id: "main", machine_name: "main", label: "Main", blocks: [
    { id: "text", type: "paragraph", attrs: { text: Array(200).fill("word").join(" ") } },
    { id: "related", type: "related", attrs: { items: [{ kind: "entity", entity_type: "post", entity_id: 5, title: "Cached label" }] } },
    { id: "reading", type: "reading_time", attrs: {} },
  ] }]);
  const markup = render([{ id: "section", type: "section", attrs: { layout_id: 18, section_id: "main" } }], [shared], {
    resolvedLinks: { related: [{ title: "Public post", url: "/read/public" }] },
  });
  assert.match(markup, /Public post/);
  assert.doesNotMatch(markup, /Cached label/);
  assert.equal(count(markup, "1 min read"), 1);
});

test("reading-time text extraction tolerates malformed legacy list and button attrs", () => {
  const blocks: Block[] = [
    { id: "list", type: "list", attrs: { items: { invalid: true } } },
    { id: "buttons", type: "buttons", attrs: { buttons: [null, { text: "Safe", url: "/safe" }] } },
    { id: "reading", type: "reading_time", attrs: {} },
  ];
  assert.equal(blocksToPlainText(blocks), "Safe");
  assert.doesNotThrow(() => render(blocks));
});

