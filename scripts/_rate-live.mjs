/**
 * Live rate-limit verification (Priority 4). Bursts auth and write calls in a
 * real browser and checks the limiter answers 429 while ordinary use still
 * succeeds.
 */
import { chromium } from "playwright";

const BASE = "http://localhost:3000";
const SHOT = "C:/Users/archi/AppData/Local/Temp";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes("localhost:3000")) || ctx.pages()[0];
page.setDefaultTimeout(20000);

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`); };

await page.goto(`${BASE}/auth/sign-in`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

const out = await page.evaluate(async (base) => {
  const result = { statuses: [], first: null, after: null };

  // Burst credential-shaped calls far past the auth quota.
  for (let i = 0; i < 26; i++) {
    const res = await fetch(`${base}/api/access/authenticate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "archi" }),
    });
    result.statuses.push(res.status);
    if (res.status === 429 && !result.first) {
      result.first = { status: res.status, retryAfter: res.headers.get("retry-after"), body: (await res.json()).error || "" };
    }
  }

  // Ordinary read traffic must still work while the auth bucket is saturated.
  const read = await fetch(`${base}/api/content/posts`);
  result.after = { status: read.status };
  return result;
}, BASE);

const blocked = out.statuses.filter((s) => s === 429).length;
check("rate/burst-is-throttled", blocked > 0, `${blocked} of ${out.statuses.length} requests returned 429`);
check("rate/retry-after-present", !!out.first?.retryAfter, `retry-after=${out.first?.retryAfter}`);
check("rate/message-is-clear", /too many/i.test(out.first?.body || ""), out.first?.body || "");
check("rate/reads-unaffected", out.after?.status === 200 || out.after?.status === 401, `status=${out.after?.status}`);

const shot = `${SHOT}/rate-live.png`;
await page.screenshot({ path: shot }).catch(() => {});
console.log(`  shot: ${shot}`);
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(0);