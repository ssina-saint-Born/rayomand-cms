import assert from "node:assert/strict";
import test from "node:test";
import type { TranslationService } from "../lib/machine-translation";
import {
  discoveryProviderEndpoint,
  redactProviderSecret,
  validateAdvisoryProposals,
} from "../lib/discovery/ai";
import {
  formatIndexNowKeyLocation,
  indexNowThrottleDecision,
  normalizeIndexNowOrigin,
  normalizeIndexNowUrl,
  validateIndexNowKey,
} from "../lib/discovery/indexnow";

function provider(patch: Partial<TranslationService> = {}): TranslationService {
  return {
    id: 1,
    slug: "approved-provider",
    name: "Approved provider",
    kind: "llm",
    base_url: "https://provider.example/v1",
    api_key: "secret-provider-value",
    model: "configured-model",
    settings: {},
    active: 1,
    is_default: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
}

test("IndexNow throttle allows the first request and waits at least 120 seconds", () => {
  assert.deepEqual(indexNowThrottleDecision(null, 1_000), {
    allowed: true,
    retry_after_seconds: 0,
    last_submission_at: null,
  });
  const last = "2026-11-15T12:00:00.000Z";
  const start = Date.parse(last);
  assert.equal(indexNowThrottleDecision(last, start + 119_999).allowed, false);
  assert.equal(indexNowThrottleDecision(last, start + 119_999).retry_after_seconds, 1);
  assert.equal(indexNowThrottleDecision(last, start + 120_000).allowed, true);
  assert.equal(indexNowThrottleDecision("invalid", start).allowed, true);
});

test("IndexNow normalizes same-origin URLs and formats a public key location", () => {
  const origin = normalizeIndexNowOrigin("https://Example.com:443/site/base");
  assert.equal(origin, "https://example.com");
  assert.equal(normalizeIndexNowOrigin("https://Example.com./site/base"), "https://example.com");
  assert.equal(normalizeIndexNowOrigin("https://[2606:4700:4700::1111]/site/base"), "https://[2606:4700:4700::1111]");
  assert.equal(normalizeIndexNowUrl("/read/hello world#section", origin), "https://example.com/read/hello%20world");
  assert.equal(normalizeIndexNowUrl("https://example.com:443/read/hello#section", origin), "https://example.com/read/hello");
  assert.throws(() => normalizeIndexNowUrl("https://other.example/read/hello", origin), /configured public site origin/);
  assert.throws(() => normalizeIndexNowOrigin("http://127.0.0.1:3131"), /public site origin/);
  assert.equal(validateIndexNowKey("abcdefghijklmnop"), true);
  assert.equal(validateIndexNowKey("short"), false);
  assert.equal(
    formatIndexNowKeyLocation(origin, "abcdefghijklmnop"),
    "https://example.com/api/discovery/indexnow/key/abcdefghijklmnop",
  );
});

test("Discovery AI validates approved model endpoints without allowing private providers", () => {
  assert.equal(discoveryProviderEndpoint(provider()).href, "https://provider.example/v1/chat/completions");
  assert.equal(discoveryProviderEndpoint(provider({ base_url: "http://localhost:11434/v1" })).href, "http://localhost:11434/v1/chat/completions");
  assert.throws(() => discoveryProviderEndpoint(provider({ base_url: "https://192.168.1.20/v1" })), /Private/);
  assert.throws(() => discoveryProviderEndpoint(provider({ base_url: "http://provider.example/v1" })), /HTTPS/);
  assert.throws(() => discoveryProviderEndpoint(provider({ model: "" })), /model/);
  assert.throws(() => discoveryProviderEndpoint(provider({ kind: "deepl" })), /language-model provider/);
});

test("advisory proposals are bounded, deduplicated, and never include applied state", () => {
  const proposals = validateAdvisoryProposals({
    keyphrases: [" Search Intelligence ", "search intelligence", "native SEO"],
    title: " A useful title ",
    description: "A concise description.",
    internal_links: [
      { anchor: "Discovery guide", context: "Link from the relevant sentence." },
      { anchor: "", context: "invalid" },
    ],
  });
  assert.equal(proposals.advisory_only, true);
  assert.deepEqual(proposals.keyphrases, ["Search Intelligence", "native SEO"]);
  assert.equal(proposals.title, "A useful title");
  assert.deepEqual(proposals.internal_links, [{ anchor: "Discovery guide", context: "Link from the relevant sentence." }]);
  assert.equal("applied" in proposals, false);
  assert.throws(() => validateAdvisoryProposals({ keyphrases: [], title: "", description: "" }), /no usable/);
  assert.throws(() => validateAdvisoryProposals({ keyphrases: "not-an-array" }), /invalid keyphrases/);
});

test("provider secrets are redacted from diagnostic text", () => {
  assert.equal(
    redactProviderSecret("request failed with secret-provider-value", "secret-provider-value"),
    "request failed with [redacted]",
  );
  assert.equal(redactProviderSecret("credential \"quoted\"", "\"quoted\""), "credential [redacted]");
  assert.equal(redactProviderSecret("token=a", "a"), "token=[redacted]");
  assert.equal(redactProviderSecret("token=key%20%2F%20value", "key / value"), "token=[redacted]");
});
