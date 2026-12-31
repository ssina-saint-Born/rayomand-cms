import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { activeFrontend, resetFrontendRouteCache } from "../lib/theme/frontend-route";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "rayomand-frontend-wasm-"));
const frontendRoot = path.join(tempRoot, "public", "frontends");
await mkdir(frontendRoot, { recursive: true });
const originalCwd = process.cwd();
process.chdir(tempRoot);
let installModule: typeof import("../lib/theme/install");
try {
  installModule = await import("../lib/theme/install");
} finally {
  process.chdir(originalCwd);
}
const { frontendHasWasm, invalidateFrontendWasmCache } = installModule;

after(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

let seq = 0;
function nextSlug(): string {
  seq++;
  return `fixture-${process.pid}-${seq}`;
}

async function makeFrontend(slug: string, files: Record<string, string> = {}): Promise<string> {
  const dir = path.join(frontendRoot, slug);
  await mkdir(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    const target = path.join(dir, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  }
  return dir;
}

test("frontendHasWasm validates slugs, missing dirs and non-wasm packages", async () => {
  const slug = nextSlug();
  try {
    const dir = await makeFrontend(slug, { "index.html": "<html></html>" });
    assert.equal(await frontendHasWasm(slug), false);
    assert.equal(await frontendHasWasm("missing-frontend"), false);
    assert.equal(await frontendHasWasm("../etc"), false);
    assert.equal(await frontendHasWasm("Uppercase"), false);
    assert.equal(await frontendHasWasm(""), false);
    assert.ok(dir.startsWith(frontendRoot));
  } finally {
    invalidateFrontendWasmCache(slug);
    await rm(path.join(frontendRoot, slug), { recursive: true, force: true });
  }
});

test("frontendHasWasm finds root, nested and uppercase .wasm files", async () => {
  for (const [files, label] of [
    [{ "engine.wasm": "wasm" }, "root"],
    [{ "assets/engine.wasm": "wasm" }, "nested"],
    [{ "engine.WASM": "wasm" }, "uppercase"],
  ] as Array<[Record<string, string>, string]>) {
    const slug = nextSlug();
    try {
      await makeFrontend(slug, files);
      assert.equal(await frontendHasWasm(slug), true, label);
    } finally {
      invalidateFrontendWasmCache(slug);
      await rm(path.join(frontendRoot, slug), { recursive: true, force: true });
    }
  }
});

test("frontendHasWasm ignores dotfiles and dot-directories", async () => {
  const slug = nextSlug();
  try {
    await makeFrontend(slug, {
      ".hidden.wasm": "wasm",
      ".cache/app.wasm": "wasm",
      "index.html": "<html></html>",
    });
    assert.equal(await frontendHasWasm(slug), false);
  } finally {
    invalidateFrontendWasmCache(slug);
    await rm(path.join(frontendRoot, slug), { recursive: true, force: true });
  }
});

test("frontendHasWasm refuses symlinked wasm files and symlinked directories", async (t) => {
  const slug = nextSlug();
  const outside = path.join(tempRoot, "outside-wasm");
  try {
    await makeFrontend(slug, { "index.html": "<html></html>" });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "engine.wasm"), "wasm");
    try {
      await symlink(path.join(outside, "engine.wasm"), path.join(frontendRoot, slug, "linked.wasm"));
      await symlink(outside, path.join(frontendRoot, slug, "linked-dir"));
    } catch (error: any) {
      if (error?.code === "EPERM" || error?.code === "EACCES") {
        t.diagnostic(`skipped symlink checks: ${error.code}`);
        return;
      }
      throw error;
    }
    assert.equal(await frontendHasWasm(slug), false);
  } finally {
    invalidateFrontendWasmCache(slug);
    await rm(path.join(frontendRoot, slug), { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("frontendHasWasm cache honours invalidation after add and remove", async () => {
  const slug = nextSlug();
  const dir = path.join(frontendRoot, slug);
  try {
    await makeFrontend(slug, { "index.html": "<html></html>" });
    assert.equal(await frontendHasWasm(slug), false);
    await writeFile(path.join(dir, "engine.wasm"), "wasm");
    assert.equal(await frontendHasWasm(slug), false, "cached false before invalidation");
    invalidateFrontendWasmCache(slug);
    assert.equal(await frontendHasWasm(slug), true);
    await rm(path.join(dir, "engine.wasm"));
    assert.equal(await frontendHasWasm(slug), true, "cached true before invalidation");
    invalidateFrontendWasmCache(slug);
    assert.equal(await frontendHasWasm(slug), false);
  } finally {
    invalidateFrontendWasmCache(slug);
    await rm(dir, { recursive: true, force: true });
  }
});

test("frontendHasWasm never escapes FRONTEND_ROOT", async () => {
  const outsideSlug = path.join(tempRoot, "public", "outside-fe");
  const slug = nextSlug();
  try {
    await mkdir(outsideSlug, { recursive: true });
    await writeFile(path.join(outsideSlug, "engine.wasm"), "wasm");
    assert.equal(await frontendHasWasm("outside-fe"), false);
    assert.equal(await frontendHasWasm("../outside-fe"), false);
    await symlink(outsideSlug, path.join(frontendRoot, slug)).catch(() => {});
    assert.equal(await frontendHasWasm(slug), false);
  } finally {
    invalidateFrontendWasmCache(slug);
    await rm(path.join(frontendRoot, slug), { recursive: true, force: true });
    await rm(outsideSlug, { recursive: true, force: true });
  }
});

test("activeFrontend parses hasWasm strictly and caches per TTL", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  resetFrontendRouteCache();
  try {
    let now = originalNow();
    Date.now = () => now;
    let calls = 0;
    let payload: Record<string, unknown> = { slug: "demo", entry: "index.html", hasWasm: true };
    globalThis.fetch = (async () => {
      calls++;
      return { ok: true, json: async () => payload };
    }) as any;

    assert.deepEqual(await activeFrontend({} as Request), { slug: "demo", entry: "index.html", hasWasm: true });
    assert.equal(calls, 1);
    payload = { slug: "other", entry: "other.html", hasWasm: false };
    assert.deepEqual(await activeFrontend({} as Request), { slug: "demo", entry: "index.html", hasWasm: true });
    assert.equal(calls, 1, "within TTL uses cached metadata");
    now += 2_001;
    assert.deepEqual(await activeFrontend({} as Request), { slug: "other", entry: "other.html", hasWasm: false });
    assert.equal(calls, 2, "after TTL refetches");

    for (const bad of ["true", undefined, false, 1]) {
      resetFrontendRouteCache();
      payload = { slug: "demo", entry: "index.html", hasWasm: bad };
      const result = await activeFrontend({} as Request);
      assert.equal(result.hasWasm, false, `hasWasm ${JSON.stringify(bad)} must be false`);
    }

    resetFrontendRouteCache();
    globalThis.fetch = (async () => { throw new Error("offline"); }) as any;
    assert.deepEqual(await activeFrontend({} as Request), { slug: "", entry: null, hasWasm: false });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    resetFrontendRouteCache();
  }
});

test("source invariants: zero-import route, gated wasm CSP, three hasWasm responses", () => {
  const routeSource = readFileSync(path.join(repoRoot, "lib/theme/frontend-route.ts"), "utf8");
  assert.equal(/^\s*import\b/m.test(routeSource), false, "frontend-route must stay zero-import");

  const middlewareSource = readFileSync(path.join(repoRoot, "middleware.ts"), "utf8");
  const cspForStart = middlewareSource.indexOf("function cspFor(");
  const frontendStart = middlewareSource.indexOf("function cspForFrontend(");
  assert.ok(cspForStart >= 0 && frontendStart > cspForStart);
  const cspForSource = middlewareSource.slice(cspForStart, frontendStart);
  assert.equal(cspForSource.includes("wasm-unsafe-eval"), false, "built-in cspFor must not allow wasm");

  const frontendFn = middlewareSource.slice(frontendStart, middlewareSource.indexOf("\n// Multilingual", frontendStart));
  assert.match(frontendFn, /allowWasm\s*=\s*false/);
  assert.match(frontendFn, /allowWasm\s*\?\s*"script-src 'self' 'wasm-unsafe-eval'"\s*:\s*"script-src 'self'"/);
  assert.equal(frontendFn.includes("'unsafe-eval'"), false, "cspForFrontend must never add unsafe-eval");

  assert.match(
    middlewareSource,
    /\(pathname\.split\("\/"\)\[2\]\s*\|\|\s*""\)\.toLowerCase\(\)\s*===\s*frontend\.slug/,
    "direct frontend asset access must match the active slug",
  );

  const routeHandler = readFileSync(path.join(repoRoot, "app/api/public/frontend/route.ts"), "utf8");
  assert.equal((routeHandler.match(/hasWasm:\s*false/g) || []).length, 2, "both empty paths emit hasWasm: false");
  assert.match(routeHandler, /\{\s*slug,\s*entry:\s*found\.entry,\s*hasWasm\s*\}/);
});

test("hasUnsafeEval tokenizes CSP policies, directives and source tokens", async () => {
  const { runInNewContext } = await import("node:vm");
  const source = readFileSync(path.join(repoRoot, "scripts/sec-live-test.mjs"), "utf8");
  const start = source.indexOf("function hasUnsafeEval(");
  assert.ok(start >= 0, "hasUnsafeEval must exist in sec-live-test.mjs");
  const bodyStart = source.indexOf("{", start);
  assert.ok(bodyStart > start, "hasUnsafeEval must have a body");
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.ok(end > bodyStart, "hasUnsafeEval body must be balanced");
  const fnSource = source.slice(start, end);
  const hasUnsafeEval = runInNewContext(`(${fnSource})`, Object.create(null)) as (header: unknown) => boolean;

  const cases: Array<[unknown, boolean, string]> = [
    ["", false, "empty header"],
    ["default-src 'self'; script-src 'self'", false, "no eval token"],
    ["default-src 'self'; script-src 'self' 'wasm-unsafe-eval'", false, "wasm token"],
    ["default-src 'self'; script-src 'self' 'WASM-UNSAFE-EVAL'", false, "uppercase wasm token"],
    ["default-src 'self'; report-uri /unsafe-eval", false, "path containing unsafe-eval"],
    ["default-src 'self'; script-src 'self' https://unsafe-eval.example", false, "hostname containing unsafe-eval"],
    ["default-src 'self'; script-src 'self' 'unsafe-eval'", true, "single-quoted token"],
    ["default-src 'self'; script-src 'self' 'UNSAFE-EVAL'", true, "uppercase single-quoted token"],
    ["default-src 'self'; script-src 'self' \"unsafe-eval\"", true, "double-quoted token"],
    ["default-src 'self'; script-src 'self' unsafe-eval", true, "bare token"],
    ["default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'", true, "allowed token next to wasm token"],
    ["default-src 'self'; script-src 'self' 'unsafe-eval', default-src 'self'", true, "multi-policy merged header"],
    [undefined, false, "undefined header"],
    [null, false, "null header"],
    ["unsafe-eval", false, "directive name only"],
  ];
  for (const [header, expected, label] of cases) {
    assert.equal(hasUnsafeEval(header), expected, `${label}: ${String(header)}`);
  }
});
