import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FRONTEND_CONTENT_TYPES,
  frontendTarget,
  hasFileExtension,
} from "../lib/theme/frontend-route";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const active = { slug: "demo", entry: "index.html" };

test("FRONTEND_CONTENT_TYPES covers all 33 extensions with the expected MIME types", () => {
  assert.equal(Object.keys(FRONTEND_CONTENT_TYPES).length, 33);
  assert.equal(FRONTEND_CONTENT_TYPES[".wasm"], "application/wasm");
  assert.equal(FRONTEND_CONTENT_TYPES[".glb"], "model/gltf-binary");
  assert.equal(FRONTEND_CONTENT_TYPES[".gltf"], "model/gltf+json");
  assert.equal(FRONTEND_CONTENT_TYPES[".bmp"], "image/bmp");
  assert.equal(FRONTEND_CONTENT_TYPES[".eot"], "application/vnd.ms-fontobject");
  assert.equal(FRONTEND_CONTENT_TYPES[".ogg"], "audio/ogg");
  assert.equal(FRONTEND_CONTENT_TYPES[".webmanifest"], "application/manifest+json; charset=utf-8");
  assert.equal(FRONTEND_CONTENT_TYPES[".pdf"], "application/pdf");
  assert.equal(FRONTEND_CONTENT_TYPES[".zip"], "application/zip");
});

test("previously drifting extensions are treated as static assets", () => {
  const extensions = [".wasm", ".glb", ".gltf", ".bmp", ".eot", ".ogg", ".webmanifest", ".pdf", ".zip", ".WASM"];
  for (const ext of extensions) {
    const pathname = `/assets/file${ext}`;
    assert.equal(hasFileExtension(pathname), true, `${ext} should be a static extension`);
    const target = frontendTarget(pathname, active);
    assert.equal(target, `/frontends/demo/assets/file${ext}`);
    assert.notEqual(target, "/frontends/demo/index.html");
  }
  assert.equal(hasFileExtension("/assets/file.WASM"), true);
});

test("frontendTarget falls back to entry for routes and rejects reserved paths", () => {
  assert.equal(frontendTarget("/blog/my-post", active), "/frontends/demo/index.html");
  assert.equal(frontendTarget("/", { slug: "demo", entry: null }), "/frontends/demo/index.html");
  assert.equal(frontendTarget("/blog/my-post", { slug: "demo", entry: "home.html" }), "/frontends/demo/home.html");
  for (const reserved of ["/api/public/posts", "/studio/themes", "/_next/static/x.js", "/rayomand-check"]) {
    assert.equal(frontendTarget(reserved, active), null, `${reserved} should be reserved`);
  }
});

test("route and docs share the single source of truth", () => {
  const routeSource = readFileSync(path.join(root, "app/frontends/[...path]/route.ts"), "utf8");
  assert.match(routeSource, /import\s*\{\s*FRONTEND_CONTENT_TYPES\s*\}\s*from\s*["']@\/lib\/theme\/frontend-route["']/);
  assert.doesNotMatch(routeSource, /(?:const|let|var)\s+CONTENT_TYPES\b/);
  assert.match(routeSource, /FRONTEND_CONTENT_TYPES\[ext\]/);

  const spec = readFileSync(path.join(root, "FRONTEND-PACKAGE-SPEC.md"), "utf8");
  const contract = readFileSync(path.join(root, "vendor/CONTRACT.md"), "utf8");
  assert.ok(!spec.includes("static React"), "spec still mentions static React");
  assert.ok(!spec.includes("no UI/API to delete"), "spec still says there is no UI/API to delete");
  assert.ok(!contract.includes("(React/Next export)"), "contract still says React/Next export");
});
