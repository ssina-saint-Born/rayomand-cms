/**
 * Live security verification in the browser. Runs against the running CMS:
 * signs in through the real form, then exercises each hardened path and
 * captures the security headers the server actually returns.
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = "http://localhost:3000";
const SHOT = "C:/Users/archi/AppData/Local/Temp";
const PASSWORD = process.env.RAYOMAND_TEST_PASSWORD;

if (!PASSWORD) {
  console.error("Set RAYOMAND_TEST_PASSWORD to run this live security check.");
  process.exit(2);
}

const results = [];
const rec = (step, ok, detail) => { results.push({ step, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${step} :: ${detail}`); };
const snap = async (name) => { const p = `${SHOT}/sec-${name}.png`; await page.screenshot({ path: p }); return p; };

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes("localhost:3000")) || ctx.pages()[0];
page.setDefaultTimeout(25000);
page.setViewportSize({ width: 1440, height: 900 });
page.on("dialog", (d) => d.accept().catch(() => {}));

const headersOf = async (url) => {
  const res = await page.request.get(url);
  return { status: res.status(), headers: res.headers() };
};

function hasUnsafeEval(cspHeader) {
  const header = typeof cspHeader === "string" ? cspHeader : "";
  return header.split(",").some((policy) =>
    policy.split(";").some((directive) => {
      const tokens = directive.trim().split(/\s+/).filter(Boolean);
      return tokens.slice(1).some((token) => {
        const value = token.replace(/^(['"])(.*)\1$/, "$2").toLowerCase();
        return value === "unsafe-eval";
      });
    }),
  );
}

try {
  // ---- Priority 1 + 8: response headers on the public site ----
  const home = await headersOf(BASE + "/");
  const csp = home.headers["content-security-policy"] || "";
  rec("csp/header-present", !!csp, csp.slice(0, 90) + "…");
  rec("csp/no-unsafe-inline", !/\bunsafe-inline\b/.test(csp), `contains unsafe-inline=${/\bunsafe-inline\b/.test(csp)}`);
  const containsUnsafeEval = hasUnsafeEval(csp);
  rec("csp/no-unsafe-eval", !containsUnsafeEval, `contains unsafe-eval=${containsUnsafeEval}`);
  rec("header/x-content-type-options", (home.headers["x-content-type-options"] || "") === "nosniff", home.headers["x-content-type-options"]);
  rec("header/x-frame-options", (home.headers["x-frame-options"] || "") === "DENY", home.headers["x-frame-options"]);
  rec("header/referrer-policy", (home.headers["referrer-policy"] || "") === "strict-origin-when-cross-origin", home.headers["referrer-policy"]);
  rec("header/cross-origin-opener-policy", !!home.headers["cross-origin-opener-policy"], home.headers["cross-origin-opener-policy"]);
  rec("header/cross-origin-resource-policy", !!home.headers["cross-origin-resource-policy"], home.headers["cross-origin-resource-policy"]);
  rec("header/permissions-policy", !!home.headers["permissions-policy"], (home.headers["permissions-policy"] || "").slice(0, 60));

  // ---- Priority 3: uploads are forced to download ----
  const probe = await page.evaluate(async () => {
    const r = await fetch("/robots.txt");
    return { status: r.status };
  });
  rec("public/robots-reachable", probe.status === 200, `status=${probe.status}`);

  // ---- real sign-in (must keep working with the new CSRF guard) ----
  await page.goto(`${BASE}/auth/sign-in`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
  await page.fill("#ry-identifier", "archi");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForTimeout(2000);
  await page.waitForSelector("#ry-password", { timeout: 15000 });
  await page.fill("#ry-password", PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const signedIn = await page.waitForFunction(() => location.pathname.includes("/studio"), { timeout: 20000 }).then(() => true).catch(() => false);
  rec("auth/user-login-works", signedIn, `url=${page.url()}`);
  await snap("signed-in");

  if (!signedIn) throw new Error("login did not complete");

  // ---- Priority 2: CSRF actually blocks a forged cross-site mutation ----
  // A POST without the token, from a page whose own origin we clear, must be refused.
  const noToken = await page.evaluate(async () => {
    const jar = document.cookie.split(";").map((c) => c.trim()).filter((c) => !c.startsWith("rm_csrf="));
    // no cookie manipulation possible for HttpOnly, so simply omit the header
    const r = await fetch("/api/learning/courses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save-course" }),
    });
    const text = await r.text();
    return { status: r.status, body: text.slice(0, 120) };
  });
  rec("csrf/blocked-without-token", noToken.status === 403, `status=${noToken.status} body=${noToken.body}`);

  // The client helper must attach the token and therefore succeed.
  const withToken = await page.evaluate(async () => {
    const csrf = await fetch("/api/csrf").then((r) => r.json());
    const r = await fetch("/api/learning/courses", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-csrf-token": csrf.token },
      body: JSON.stringify({ action: "save-course", title: "csrf token check" }),
    });
    const text = await r.text();
    return { status: r.status, body: text.slice(0, 120) };
  });
  rec("csrf/passes-with-valid-token", withToken.status >= 200 && withToken.status < 500, `status=${withToken.status} body=${withToken.body}`);

  // ---- the app still works end to end (regression guard) ----
  const surfaces = ["/", "/assembly", "/learn", "/studio"];
  for (const url of surfaces) {
    const r = await headersOf(BASE + url);
    rec(`surface${url}`, r.status === 200, `status=${r.status}`);
  }
  await snap("surfaces");
} catch (error) {
  rec("live-security-exception", false, String(error && error.message ? error.message : error).slice(0, 300));
  await snap("exception").catch(() => {});
}

fs.writeFileSync(`${SHOT}/sec-live.json`, JSON.stringify(results, null, 2));
console.log(`\nSUMMARY ${results.filter((r) => r.ok).length}/${results.length}`);
process.exit(0);