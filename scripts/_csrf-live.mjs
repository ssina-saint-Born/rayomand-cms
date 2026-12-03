/**
 * Live CSRF verification (Priority 2). Confirms a mutating request without a
 * token is refused, and a request carrying a freshly issued token is accepted
 * by the guard (it may still fail auth for other reasons).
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

// Observe what the sign-in page itself sends, to prove the client attaches a token.
const seen = [];
page.on("response", async (r) => {
  const req = r.request();
  if (req.method() !== "GET" && r.url().includes("/api/")) {
    const entry = seen.find((s) => s.url === req.url().replace(BASE, "")) || { url: req.url().replace(BASE, ""), token: req.headers()["x-csrf-token"] || null, status: 0 };
    entry.status = r.status();
    if (!seen.includes(entry)) seen.push(entry);
  }
});

await page.goto(`${BASE}/auth/sign-in`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3500);

// Drive the real form so the app itself performs a mutating request.
await page.fill("#ry-identifier", "archi");
await page.getByRole("button", { name: "Continue", exact: true }).click();
await page.waitForTimeout(2500);

const probe = await page.evaluate(async (base) => {
  const out = {};
  // A real mutating request with no token at all.
  const bare = await fetch(`${base}/api/content/posts`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  out.bare = { status: bare.status, body: (await bare.json()).error || "" };

  // Now obtain a token the same way the app does, then repeat.
  const csrf = await fetch(`${base}/api/csrf`);
  const { token } = await csrf.json();
  out.cookieSet = /rm_csrf=/.test("");
  const carried = await fetch(`${base}/api/content/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": token },
    body: "{}",
  });
  out.carried = { status: carried.status, body: (await carried.json()).error || "" };

  // Safe methods stay open.
  const get = await fetch(`${base}/api/content/posts`);
  out.get = { status: get.status };
  return out;
}, BASE);

check("csrf/bare-mutation-blocked", probe.bare.status === 403, `status=${probe.bare.status} error=${probe.bare.body}`);
check("csrf/error-mentions-token", /CSRF/i.test(probe.bare.body), probe.bare.body);
check("csrf/token-carrying-not-csrf-blocked", !/CSRF/i.test(probe.carried.body), `status=${probe.carried.status} error=${probe.carried.body}`);
check("csrf/read-open", probe.get.status === 200 || probe.get.status === 401, `status=${probe.get.status}`);
// Requests the app itself makes (the real form submit) must carry a token.
  const appRequests = seen.filter((s) => s.url.includes("/api/access/authenticate"));
  check("csrf/client-attaches-header", appRequests.length > 0 && appRequests.every((s) => !!s.token), JSON.stringify(appRequests.slice(0, 2)));
  check("csrf/real-submit-not-blocked", appRequests.every((s) => s.status !== 403), JSON.stringify(appRequests.map((s) => s.status)));

const shot = `${SHOT}/csrf-live.png`;
await page.screenshot({ path: shot }).catch(() => {});
console.log(`  shot: ${shot}`);
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(0);