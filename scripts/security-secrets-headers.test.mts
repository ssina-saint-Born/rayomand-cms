import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import {
  MAX_DISCOVERY_PROOF_BODY_BYTES,
  signDiscoveryInternalBody,
  verifyDiscoveryInternalRequest,
} from "../lib/discovery/internal";
import { csrfGuard, generateCsrfToken, verifyCsrfToken } from "../lib/security/csrf";
import { getRateBucketAndIdentity, isRateLimitExempt } from "../lib/security/rate-limit";

const nativeRequire = createRequire(import.meta.url);
const ENV_KEYS = ["SESSION_SECRET", "MAIL_SESSION_SECRET", "DATABASE_URL"] as const;
type EnvKey = typeof ENV_KEYS[number];

async function withEnv(
  overrides: Partial<Record<EnvKey, string | undefined>>,
  run: () => Promise<void> | void,
): Promise<void> {
  const saved = new Map<EnvKey, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  for (const key of ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      const value = overrides[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    } else {
      delete process.env[key];
    }
  }
  try {
    await run();
  } finally {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function loadPostPasswordModule() {
  const filename = fileURLToPath(new URL("../lib/post-password.ts", import.meta.url));
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      fileName: filename,
    },
  }).outputText;
  const db = {
    async one() { return { password_hash: "hash", password_version: 2 }; },
    async many() { return []; },
    async execute() { return { id: 0, changes: 0 }; },
  };
  const module = { exports: {} as any };
  const localRequire = (id: string) => {
    if (id === "next/headers") return { cookies: () => ({ get: () => undefined, set: () => undefined }) };
    if (id === "./db") return { getDb: () => db };
    if (id === "./password") return { hashPassword: (value: string) => value, verifyPassword: () => true };
    if (id.startsWith("node:")) return nativeRequire(id);
    throw new Error(`Unmocked import ${id} in post-password`);
  };
  new Function("require", "module", "exports", "__filename", "__dirname", compiled)(
    localRequire, module, module.exports, filename, dirname(filename),
  );
  return module.exports;
}

test("csrf secret fails closed when SESSION_SECRET and MAIL_SESSION_SECRET are unset or empty", async () => {
  for (const env of [
    { SESSION_SECRET: undefined, MAIL_SESSION_SECRET: undefined },
    { SESSION_SECRET: "", MAIL_SESSION_SECRET: "   " },
  ] as const) {
    await withEnv(env, async () => {
      await assert.rejects(() => generateCsrfToken(), /CSRF secret is not configured/);
      const fake = `value:${Date.now()}:${"0".repeat(64)}`;
      await assert.rejects(() => verifyCsrfToken(fake, fake), /CSRF secret is not configured/);
    });
  }
});

test("csrf works with MAIL_SESSION_SECRET alone and domain-separates it from SESSION_SECRET", async () => {
  const raw = "synthetic-shared-csrf-secret";
  await withEnv({ SESSION_SECRET: undefined, MAIL_SESSION_SECRET: raw }, async () => {
    const mailToken = await generateCsrfToken();
    assert.equal(await verifyCsrfToken(mailToken, mailToken), null);

    await withEnv({ SESSION_SECRET: raw, MAIL_SESSION_SECRET: undefined }, async () => {
      assert.match((await verifyCsrfToken(mailToken, mailToken)) || "", /Invalid CSRF token signature/);
      const sessionToken = await generateCsrfToken();
      assert.equal(await verifyCsrfToken(sessionToken, sessionToken), null);
    });
  });
});

test("csrfGuard requires a cryptographically valid internal proof for redirect-hits", async () => {
  await withEnv({ SESSION_SECRET: undefined, MAIL_SESSION_SECRET: "synthetic-discovery-secret" }, async () => {
    const body = JSON.stringify({ rule_id: 7, path: "/old", referrer: "" });
    const proof = await signDiscoveryInternalBody(body);
    const makeReq = (proofValue: string, rawBody: string = body) => new Request("http://localhost/api/discovery/redirect-hits", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-rm-internal": "1",
        "x-rm-discovery-proof": proofValue,
      },
      body: rawBody,
    });

    const fake = await csrfGuard(makeReq(`v1.${Math.floor(Date.now() / 1000)}.${"A".repeat(43)}`));
    assert.equal(fake?.status, 403);

    assert.equal(await csrfGuard(makeReq(proof)), null);
    const replayed = await csrfGuard(makeReq(proof, `${body} `));
    assert.equal(replayed?.status, 403);
    assert.equal(await csrfGuard(makeReq(proof), { verifiedInternalProof: true }), null);
  });
});

test("verifyDiscoveryInternalRequest fails closed on invalid requests and accepts a valid signed POST", async () => {
  await withEnv({ MAIL_SESSION_SECRET: "synthetic-discovery-secret" }, async () => {
    const url = "http://localhost/api/discovery/redirect-hits";
    const body = JSON.stringify({ rule_id: 1, path: "/a", referrer: "" });
    const proof = await signDiscoveryInternalBody(body);
    const headers = {
      "content-type": "application/json",
      "x-rm-internal": "1",
      "x-rm-discovery-proof": proof,
    };

    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, { method: "POST", headers, body })), true);
    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, { method: "GET", headers })), false);
    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, {
      method: "POST",
      headers: { ...headers, "x-rm-internal": "0" },
      body,
    })), false);
    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, {
      method: "POST",
      headers: { ...headers, "x-rm-discovery-proof": "not-a-proof" },
      body,
    })), false);

    const expiredProof = `v1.${Math.floor(Date.now() / 1000) - 121}.${"A".repeat(43)}`;
    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, {
      method: "POST",
      headers: { ...headers, "x-rm-discovery-proof": expiredProof },
      body,
    })), false);

    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, {
      method: "POST",
      headers: { ...headers, "content-length": String(MAX_DISCOVERY_PROOF_BODY_BYTES + 1) },
      body,
    })), false);

    const big = "x".repeat(MAX_DISCOVERY_PROOF_BODY_BYTES + 1);
    const bigProof = await signDiscoveryInternalBody(big);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big.slice(0, 10_000)));
        controller.enqueue(new TextEncoder().encode(big.slice(10_000)));
        controller.close();
      },
    });
    const chunked = new Request(url, {
      method: "POST",
      headers: { ...headers, "x-rm-discovery-proof": bigProof },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    assert.equal(await verifyDiscoveryInternalRequest(chunked), false);

    assert.equal(await verifyDiscoveryInternalRequest(new Request(url, {
      method: "POST",
      headers,
      body: `${body} `,
    })), false);
  });
});

test("post-password fails closed without secret and works with MAIL_SESSION_SECRET", async () => {
  const mod = loadPostPasswordModule();
  const req = new Request("http://localhost/read/spring", {
    headers: { "user-agent": "ua", "x-real-ip": "198.51.100.1" },
  });

  for (const env of [
    { MAIL_SESSION_SECRET: undefined, DATABASE_URL: undefined },
    { MAIL_SESSION_SECRET: "", DATABASE_URL: "   " },
  ] as const) {
    await withEnv(env, async () => {
      await assert.rejects(() => mod.getContentPasswordState(5, req), /Post password secret is not configured/);
    });
  }

  await withEnv({ MAIL_SESSION_SECRET: "synthetic-post-password-secret", DATABASE_URL: undefined }, async () => {
    const state = await mod.getContentPasswordState(5, req);
    assert.equal(state.protected, true);
    assert.equal(state.clientHash.length, 64);
  });
});

test("rate-limit identity ignores spoofed internal headers", () => {
  const routes: Array<[string, string, string]> = [
    ["/api/auth/login", "POST", "auth"],
    ["/api/content/themes/upload", "POST", "write"],
    ["/api/discovery/redirect-hits", "POST", "write"],
  ];
  for (const [path, method, expectedBucket] of routes) {
    for (const spoof of [
      { "x-rm-internal": "1" },
      { "x-rm-discovery-proof": "fake" },
      { "x-rm-internal": "1", "x-rm-discovery-proof": "fake" },
    ]) {
      const req = new Request(`http://localhost${path}`, {
        method,
        headers: { "content-type": "application/json", ...spoof },
      });
      const result = getRateBucketAndIdentity(req);
      assert.notEqual(result.identity, "internal", `${path} ${JSON.stringify(spoof)}`);
      assert.equal(result.bucket, expectedBucket, path);
    }
  }
});

test("isRateLimitExempt keeps bearer behavior and ignores spoofed internal headers", () => {
  const base = "http://localhost/api/content/themes/upload";
  assert.equal(isRateLimitExempt(new Request(base, { method: "POST", headers: { "x-rm-internal": "1" } })), false);
  assert.equal(isRateLimitExempt(new Request(base, { method: "POST", headers: { "x-rm-discovery-proof": "fake" } })), false);
  assert.equal(isRateLimitExempt(new Request(base, { method: "POST", headers: { authorization: "Bearer test-token" } })), true);
  assert.equal(isRateLimitExempt(new Request(base, { method: "POST", headers: { authorization: "Bearer rma_synthetic" } })), true);
});

test("middleware source strips spoofable internal headers and verifies redirect hits once", () => {
  const source = readFileSync(new URL("../middleware.ts", import.meta.url), "utf8");
  const start = source.indexOf("function requestHeaders");
  const end = source.indexOf("// Translated URL segments", start);
  assert.ok(start >= 0 && end > start, "requestHeaders helper must exist");
  const requestHeaders = source.slice(start, end);
  for (const header of [
    "x-rm-content-language",
    "x-rm-path",
    "x-rm-access-client",
    "x-rm-internal",
    "x-rm-discovery-proof",
    "x-rm-rate-bucket",
    "x-rm-rate-limit",
    "x-rm-rate-remaining",
  ]) {
    assert.match(requestHeaders, new RegExp(`headers\\.delete\\("${header}"\\)`), `requestHeaders must delete ${header}`);
  }
  assert.match(source, /verifyDiscoveryInternalRequest\(req\)/);
  assert.match(source, /csrfGuard\(req,\s*\{\s*verifiedInternalProof:/);
  assert.match(source, /const isExempt = verifiedInternalRedirectHit;/);
  assert.doesNotMatch(source, /identity\s*===\s*"internal"/);
  assert.match(source, /if \(verifiedInternalRedirectHit\) \{\s*headers\.set\("x-rm-internal", "1"\);\s*headers\.set\("x-rm-discovery-proof"/);
});
