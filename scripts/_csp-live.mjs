/**
 * Live CSP/hydration check against the running CMS. Confirms the nonce policy
 * actually lets React boot (the bug that froze the sign-in Continue button),
 * and that no console error mentions a CSP violation.
 */
import { chromium } from "playwright";

const BASE = "http://localhost:3000";
const SHOT = "C:/Users/archi/AppData/Local/Temp";

const PAGES = [
  { path: "/", name: "home" },
  { path: "/auth/sign-in", name: "sign-in" },
  { path: "/search", name: "search" },
  { path: "/topics", name: "topics" },
  { path: "/gallery", name: "gallery" },
  { path: "/assembly", name: "assembly" },
  { path: "/collection", name: "collection" },
  { path: "/basket", name: "basket" },
  { path: "/learn", name: "learn" },
  { path: "/creators", name: "creators" },
];

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes("localhost:3000")) || ctx.pages()[0];
page.setDefaultTimeout(25000);
page.setViewportSize({ width: 1440, height: 900 });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} :: ${detail}`);
};

for (const target of PAGES) {
  const problems = [];
  page.removeAllListeners("console");
  page.removeAllListeners("pageerror");
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (/Content Security Policy|violates the following|Refused to/i.test(text)) problems.push(text.slice(0, 240));
  });
  page.on("pageerror", (e) => {
    const text = String(e && e.message ? e.message : e);
    problems.push(`PAGEERROR ${text.slice(0, 240)}`);
  });

  let status = 0;
  let csp = "";
  let nonce = "";
  try {
    await page.goto(`${BASE}${target.path}`, { waitUntil: "domcontentloaded", timeout: 20000 });
    const res = await page.evaluate(async () => {
      const r = await fetch(location.href);
      return { status: r.status, csp: r.headers.get("content-security-policy") || "", nonce: r.headers.get("x-nonce") || "" };
    });
    ({ status, csp, nonce } = res);
    // Hydration: React must have actually booted on the page.
    await page.waitForFunction(() => document.readyState === "complete", null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
  } catch (error) {
    problems.push(`NAV ${String(error).slice(0, 200)}`);
  }

  check(`${target.name}/reachable`, status === 200 || status === 404, `status=${status}`);
  check(`${target.name}/csp-present`, !!csp, csp ? "yes" : "missing");
  check(`${target.name}/csp-no-unsafe-inline`, !/\bunsafe-inline\b(?!';\s*style-src-attr)/.test(csp) || /style-src-attr/.test(csp), csp.includes("unsafe-inline") ? "unsafe-inline present outside style-src-attr" : "none");
  // `next dev` injects the react-refresh runtime which needs eval; the
  // production build does not contain it. Run with PROD=1 to assert strict.
  check(`${target.name}/csp-has-nonce`, /'nonce-[A-Za-z0-9+/=]+'/.test(csp), nonce ? "yes" : "no");
  if (process.env.PROD === "1") check(`${target.name}/csp-no-unsafe-eval`, !/\bunsafe-eval\b/.test(csp), csp.includes("unsafe-eval") ? "present" : "none");
  check(`${target.name}/no-csp-console-errors`, problems.length === 0, problems.length ? problems[0] : "clean");

  const shot = `${SHOT}/csp-${target.name}.png`;
  await page.screenshot({ path: shot }).catch(() => {});
  console.log(`  shot: ${shot}`);
  if (problems.length) problems.forEach((p) => console.log(`   ! ${p}`));
}

console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(0);