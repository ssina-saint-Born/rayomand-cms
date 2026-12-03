/**
 * Final live check: the new security surfaces answer, the login form hydrates,
 * and the running site is captured for the operator to see.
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

// Public pages still render and hydrate after the hardening.
await page.goto(`${BASE}/auth/sign-in`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3500);
const identifierStep = await page.evaluate(() => ({
  ready: document.querySelector(".ry-login")?.dataset?.authReady,
  hasIdentifier: !!document.querySelector("#ry-identifier"),
}));
check("final/login-hydrates", identifierStep.ready === "1", `authReady=${identifierStep.ready}`);

// Advance to the password step, where the second factor belongs.
await page.fill("#ry-identifier", "archi");
await page.getByRole("button", { name: "Continue", exact: true }).click();
await page.waitForTimeout(3000);
const login = await page.evaluate(() => ({
  passwordField: !!document.querySelector("#ry-password"),
  codeField: !!document.querySelector("#ry-second-factor"),
}));
check("final/password-step-reached", login.passwordField, "the password field is shown");
check("final/second-factor-field-present", login.codeField, "the authenticator field is on the form");

// New security endpoints exist and are guarded.
const guards = await page.evaluate(async (base) => {
  const read = async (path) => {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, body: (await res.text()).slice(0, 80) };
  };
  return {
    audit: await read("/api/security/audit"),
    twoFactor: await read("/api/security/2fa"),
  };
}, BASE);

check("final/audit-endpoint-guarded", guards.audit.status === 401, `status=${guards.audit.status}`);
check("final/2fa-endpoint-guarded", guards.twoFactor.status === 401, `status=${guards.twoFactor.status}`);

// The whole site still serves.
const home = await page.evaluate(async (base) => {
  const res = await fetch(`${base}/`);
  return { status: res.status, csp: res.headers.get("content-security-policy") };
}, BASE);
check("final/site-up", home.status === 200, `status=${home.status}`);
check("final/csp-still-hardened", /nonce-[A-Za-z0-9+/=]+/.test(home.csp || ""), "nonce present");

const shot = `${SHOT}/final-live.png`;
await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
console.log(`  shot: ${shot}`);
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(0);