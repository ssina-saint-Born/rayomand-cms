import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import zlib from "node:zlib";

import {
  aggregateContractWarnings,
  buildAiFixPrompt,
  detectFrontendStack,
  type ContractWarning,
} from "../lib/theme/public-api-contract";
import {
  detectStackFromFiles,
  prepareUploadPackage,
  scanFrontendContract,
} from "../lib/theme/auto-package";

const SAMPLE_WARNING: ContractWarning = {
  id: "featured-image-camel",
  severity: "warning",
  summary: "Uses `featuredImage`; public post responses use snake_case.",
  file: "src/App.vue",
  line: 3,
  fixInstruction: "Rename to the exact key `featured_image`.",
};

function pkgWith(deps: Record<string, string>, extra: Record<string, unknown> = {}) {
  return {
    name: "demo",
    scripts: { build: "vite build" },
    dependencies: deps,
    ...extra,
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const compressed = zlib.deflateRawSync(data);
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, compressed);
    centrals.push(central);
    offset += local.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

test("detectFrontendStack classifies meta-frameworks, UI stacks, server, static and unknown", () => {
  const cases: Array<[string, Parameters<typeof detectFrontendStack>[0], string]> = [
    ["react-vite", { packageJson: pkgWith({ react: "^18", vite: "^5" }) }, "React + Vite"],
    ["vue-vite", { packageJson: pkgWith({ vue: "^3", vite: "^5" }) }, "Vue + Vite"],
    ["svelte-vite", { packageJson: pkgWith({ svelte: "^4", vite: "^5" }) }, "Svelte + Vite"],
    ["sveltekit", { packageJson: pkgWith({ "@sveltejs/kit": "^2" }, { dependencies: undefined, devDependencies: { "@sveltejs/kit": "^2" } }) }, "SvelteKit"],
    ["astro", { packageJson: pkgWith({ astro: "^4" }) }, "Astro"],
    ["nextjs-static", { packageJson: pkgWith({ next: "^14" }) }, "Next.js (static export)"],
    ["nuxt-static", { packageJson: pkgWith({ nuxt: "^3" }) }, "Nuxt (static)"],
    ["angular", { packageJson: pkgWith({ "@angular/core": "^17" }) }, "Angular"],
    ["solid-vite", { packageJson: pkgWith({ "solid-js": "^1", vite: "^5" }) }, "Solid + Vite"],
    ["vite-generic", { packageJson: pkgWith({ vite: "^5" }) }, "Vite"],
    ["node-source", { packageJson: { name: "demo", scripts: { build: "tsc -p ." }, dependencies: { lodash: "^4" } } }, "frontend source project"],
  ];
  for (const [id, input, label] of cases) {
    const stack = detectFrontendStack(input);
    assert.equal(stack.id, id, id);
    assert.equal(stack.label, label, id);
    assert.equal(stack.kind, "source", id);
    assert.equal(stack.buildCommand, "npm run build", id);
  }

  const t3 = detectFrontendStack({ installClass: "t3", packageJson: pkgWith({ react: "^18", vite: "^5" }) });
  assert.equal(t3.id, "node-server");
  assert.equal(t3.label, "Node server frontend (T3)");
  assert.equal(t3.kind, "server");
  assert.deepEqual(t3.outputDirs, []);

  const staticHtml = detectFrontendStack({ filePaths: ["index.html", "assets/app.js"] });
  assert.equal(staticHtml.id, "static-html");
  assert.equal(staticHtml.label, "static HTML/CSS/JS");
  assert.equal(staticHtml.kind, "static");
  assert.deepEqual(staticHtml.outputDirs, []);

  assert.equal(detectFrontendStack({ mode: "static_raw" }).id, "static-html");
  assert.equal(detectFrontendStack({ filePaths: ["src/App.vue"] }).id, "static-html");

  const unknown = detectFrontendStack({ filePaths: ["server.js", "src/main.ts"], mode: "source_spa" });
  assert.equal(unknown.id, "unknown");
  assert.equal(unknown.label, "frontend");
  assert.equal(unknown.kind, "unknown");

  const fromFiles = detectStackFromFiles(new Map([
    ["package.json", Buffer.from(JSON.stringify(pkgWith({ vue: "^3", vite: "^5" })), "utf8")],
  ]));
  assert.equal(fromFiles.id, "vue-vite");
  assert.equal(detectStackFromFiles(new Map([["package.json", Buffer.from("{not json", "utf8")], ["index.html", Buffer.from("<html></html>")]])).id, "static-html");
});

test("scanFrontendContract scans all supported extensions and detects every rule", () => {
  const extensions = [".html", ".htm", ".vue", ".svelte", ".astro", ".cjs", ".ts", ".tsx", ".js", ".jsx", ".mjs"];
  for (const ext of extensions) {
    const file = `src/file${ext}`;
    const warnings = scanFrontendContract(new Map([
      [file, Buffer.from("const x = post.featuredImage;", "utf8")],
    ]));
    assert.ok(warnings.some((w) => w.id === "featured-image-camel" && w.file === file), ext);
  }

  const source = [
    'fetch("/api/public/not-real")',
    "const media = post.featured_media;",
    "const image = post.featuredImage;",
    "const published = post.publishedAt;",
    "const updated = post.updatedAt;",
    "const direct = post.featured_image.url;",
    '<div v-html="post.html"></div>',
    "{@html post.html}",
    "<Fragment set:html={post.html} />",
    "<a href={post.html}>read</a>",
    "<script>render(post.html)</script>",
  ].join("\n");
  const warnings = scanFrontendContract(new Map([["src/App.vue", Buffer.from(source, "utf8")]]));
  const ids = new Set(warnings.map((w) => w.id));
  for (const id of [
    "unknown-endpoint",
    "featured-media-object",
    "featured-image-camel",
    "published-at-camel",
    "updated-at-camel",
    "featured-image-object-access",
    "html-content-assumption",
  ]) {
    assert.equal(ids.has(id), true, id);
  }
  const htmlWarning = warnings.find((w) => w.id === "html-content-assumption");
  assert.ok(htmlWarning);
  assert.deepEqual(htmlWarning.lines, [7, 8, 9, 10, 11]);
  assert.equal(htmlWarning.count, 5);
});

test("scanFrontendContract skips binary/node_modules/maps and aggregates repeated hits per file", () => {
  const binary = Buffer.concat([
    Buffer.from("const x = post.featuredImage;", "utf8"),
    Buffer.from([0x00]),
    Buffer.from("post.featured_media", "utf8"),
  ]);
  const skipped = scanFrontendContract(new Map<string, Buffer>([
    ["src/binary.js", binary],
    ["node_modules/pkg/index.js", Buffer.from("post.featuredImage", "utf8")],
    ["src/bundle.js.map", Buffer.from("post.featuredImage", "utf8")],
  ]));
  assert.equal(skipped.length, 0);

  const repeated = Array.from({ length: 12 }, (_, i) => `const x${i} = post.featuredImage;`).join("\n");
  const warnings = scanFrontendContract(new Map<string, Buffer>([
    ["src/A.tsx", Buffer.from(repeated, "utf8")],
    ["src/B.vue", Buffer.from('fetch("/api/public/missing-endpoint")', "utf8")],
  ]));
  assert.equal(warnings.length, 2);
  const aggregated = warnings.find((w) => w.file === "src/A.tsx");
  assert.ok(aggregated);
  assert.equal(aggregated.id, "featured-image-camel");
  assert.equal(aggregated.count, 12);
  assert.equal(aggregated.line, 1);
  assert.deepEqual(aggregated.lines, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const unknown = warnings.find((w) => w.file === "src/B.vue");
  assert.ok(unknown);
  assert.equal(unknown.id, "unknown-endpoint");
});

test("scanFrontendContract keeps distinct unknown endpoints in one file separate", () => {
  const warnings = scanFrontendContract(new Map([
    ["src/app.js", Buffer.from([
      'fetch("/api/public/nope-one")',
      'fetch("/api/public/nope-two")',
    ].join("\n"), "utf8")],
  ]));
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every((w) => w.id === "unknown-endpoint"));
  assert.ok(warnings.some((w) => w.summary.includes("/api/public/nope-one")));
  assert.ok(warnings.some((w) => w.summary.includes("/api/public/nope-two")));
});

test("aggregateContractWarnings and buildAiFixPrompt adapt to stack and merge duplicates", () => {
  const merged = aggregateContractWarnings([
    { ...SAMPLE_WARNING, file: "src/A.tsx", line: 10 },
    { ...SAMPLE_WARNING, file: "src/A.tsx", line: 2 },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].lines, [2, 10]);
  assert.equal(merged[0].line, 2);
  assert.equal(merged[0].count, 2);
  const mergedPrompt = buildAiFixPrompt([{ ...SAMPLE_WARNING, file: "src/A.tsx", line: 10 }, { ...SAMPLE_WARNING, file: "src/A.tsx", line: 2 }]);
  assert.equal(mergedPrompt.includes("(lines 2, 10 — 2 occurrences)"), true);

  const vuePrompt = buildAiFixPrompt([SAMPLE_WARNING], {
    stack: detectFrontendStack({ packageJson: pkgWith({ vue: "^3", vite: "^5" }) }),
  });
  assert.equal(vuePrompt.includes("Vue + Vite"), true);
  assert.equal(vuePrompt.includes("npm run build"), true);
  assert.equal(vuePrompt.includes("dist/index.html"), true);

  const astroPrompt = buildAiFixPrompt([SAMPLE_WARNING], {
    stack: detectFrontendStack({ packageJson: pkgWith({ astro: "^4" }) }),
  });
  assert.equal(astroPrompt.includes("Astro"), true);
  assert.equal(astroPrompt.includes("npm run build"), true);
  assert.equal(astroPrompt.includes("dist/index.html"), true);

  const nextPrompt = buildAiFixPrompt([SAMPLE_WARNING], {
    stack: detectFrontendStack({ packageJson: pkgWith({ next: "^14" }) }),
  });
  assert.equal(nextPrompt.includes("Next.js (static export)"), true);
  assert.equal(nextPrompt.includes("npm run build"), true);
  assert.equal(nextPrompt.includes("out/index.html (with output: 'export')"), true);

  const angularPrompt = buildAiFixPrompt([SAMPLE_WARNING], {
    stack: detectFrontendStack({ packageJson: pkgWith({ "@angular/core": "^17" }) }),
  });
  assert.equal(angularPrompt.includes("Angular"), true);
  assert.equal(angularPrompt.includes("npm run build"), true);
  assert.equal(angularPrompt.includes("dist/<project>/browser/index.html or dist/index.html"), true);

  const staticPrompt = buildAiFixPrompt([SAMPLE_WARNING], {
    stack: detectFrontendStack({ filePaths: ["index.html"] }),
  });
  assert.equal(staticPrompt.includes("npm run build"), false);
  assert.equal(staticPrompt.includes("static HTML/CSS/JS"), true);
  assert.equal(staticPrompt.includes("`index.html` at the ZIP root"), true);

  const t3Prompt = buildAiFixPrompt([SAMPLE_WARNING], {
    stack: detectFrontendStack({ installClass: "t3" }),
  });
  assert.equal(t3Prompt.includes("dist/index.html"), false);
  assert.equal(t3Prompt.includes("Node server frontend (T3)"), true);
  assert.equal(t3Prompt.includes("manifest.json"), true);
  assert.equal(t3Prompt.includes("start.command"), true);

  const neutralPrompt = buildAiFixPrompt([SAMPLE_WARNING]);
  assert.equal(neutralPrompt.includes("React/Vite"), false);
  assert.equal(neutralPrompt.includes("frontend website that consumes"), true);
});

test("prepareUploadPackage returns dynamic stack confirmations and aggregated rejections", async () => {
  const vuePkg = JSON.stringify({
    name: "vue-demo",
    scripts: { build: "vite build" },
    dependencies: { vue: "^3" },
    devDependencies: { vite: "^5" },
  });

  const confirmZip = buildZip({
    "package.json": vuePkg,
    "index.html": '<div id="app"></div>',
    "src/App.vue": "<script setup>import { ref } from 'vue';</script>",
  });
  const confirmation = await prepareUploadPackage(confirmZip, "vue-demo.zip", false);
  assert.equal(confirmation.needs_confirmation, true);
  if (!confirmation.needs_confirmation)
    assert.fail("expected source_build confirmation");
  assert.equal(confirmation.reason, "source_build");
  assert.equal(confirmation.message.includes("Vue + Vite"), true);
  assert.equal(confirmation.message.includes("(package.json)"), true);

  const badVueZip = buildZip({
    "package.json": vuePkg,
    "index.html": '<div id="app"></div>',
    "src/App.vue": [
      '<template><img :src="post.featuredImage"></template>',
      "<script>const a = post.featuredImage; const b = post.featured_image.url;</script>",
    ].join("\n"),
  });
  const badVue = await prepareUploadPackage(badVueZip, "bad-vue.zip", false);
  assert.equal("rejected" in badVue && badVue.rejected, true);
  if (!("rejected" in badVue && badVue.rejected))
    assert.fail("expected rejection");
  assert.equal(badVue.code, "contract_mismatch");
  assert.equal(badVue.stack?.id, "vue-vite");
  assert.equal(badVue.fix_prompt.includes("Vue + Vite"), true);
  assert.equal(badVue.fix_prompt.includes("(lines 1, 2 — 2 occurrences)"), true);
  const camel = badVue.warnings.find((w) => w.id === "featured-image-camel");
  assert.ok(camel);
  assert.equal(camel.count, 2);
  assert.deepEqual(camel.lines, [1, 2]);

  const badHtmlZip = buildZip({
    "index.html": [
      "<img alt=\"\">",
      "<script>const a = post.featuredImage;",
      "const b = post.featuredImage;</script>",
    ].join("\n"),
  });
  const badHtml = await prepareUploadPackage(badHtmlZip, "bad-static.zip", false);
  assert.equal("rejected" in badHtml && badHtml.rejected, true);
  if (!("rejected" in badHtml && badHtml.rejected))
    assert.fail("expected rejection");
  assert.equal(badHtml.stack?.id, "static-html");
  assert.equal(badHtml.fix_prompt.includes("static HTML/CSS/JS"), true);
  assert.equal(badHtml.fix_prompt.includes("npm run build"), false);
  assert.equal(badHtml.fix_prompt.includes("(lines 2, 3 — 2 occurrences)"), true);
});

test("source invariants: contract stays zero-import and UI copy is framework-agnostic", () => {
  const contractSource = readFileSync(new URL("../lib/theme/public-api-contract.ts", import.meta.url), "utf8");
  assert.equal(/^\s*import\b/m.test(contractSource), false);

  const uiSource = readFileSync(new URL("../components/admin/ThemesManager.tsx", import.meta.url), "utf8");
  assert.equal(uiSource.includes("React/Vite source ZIP"), false);
});
