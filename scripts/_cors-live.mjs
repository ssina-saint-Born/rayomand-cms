/**
 * Live CORS verification (Priority 9): the site's own origin is allowed, an
 * unknown origin is refused, and no wildcard is ever emitted.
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

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1500);

// `page.request` sends headers from Node, so the Origin can actually be set.
const read = async (origin, path = "/api/content/posts") => {
  const res = await page.request.fetch(`${BASE}${path}`, { method: "GET", headers: origin ? { origin } : {} });
  return { status: res.status(), acao: res.headers()["access-control-allow-origin"], credentials: res.headers()["access-control-allow-credentials"], cache: res.headers()["cache-control"] };
};

const preflight = async (origin) => {
  const res = await page.request.fetch(`${BASE}/api/content/posts`, { method: "OPTIONS", headers: origin ? { origin } : {} });
  return { status: res.status(), acao: res.headers()["access-control-allow-origin"], methods: res.headers()["access-control-allow-methods"] };
};

const sameOrigin = await read(BASE);
const otherOrigin = await read("https://evil.example.com");
const preflightOther = await preflight("https://evil.example.com");
const preflightSame = await preflight(BASE);
const noOrigin = await read(null);
const pageCors = await read(BASE, "/");

check("cors/same-origin-allowed", sameOrigin.acao === BASE, `acao=${sameOrigin.acao}`);
check("cors/credentials-allowed", sameOrigin.credentials === "true", sameOrigin.credentials);
// Next rewrites Vary on API routes, so the guarantee rests on nothing being
// storable: a cache cannot serve one origin's header to another.
check("cors/api-not-storeable", sameOrigin.cache === "no-store", sameOrigin.cache);
check("cors/unknown-origin-refused", otherOrigin.acao === undefined, `acao=${otherOrigin.acao}`);
check("cors/no-wildcard", sameOrigin.acao !== "*" && otherOrigin.acao !== "*", "no * anywhere");
check("cors/no-origin-untouched", noOrigin.acao === undefined, `acao=${noOrigin.acao}`);
check("cors/page-not-cors", pageCors.acao === undefined, `acao=${pageCors.acao}`);
check("cors/preflight-unknown-refused", preflightOther.acao === undefined, `status=${preflightOther.status} acao=${preflightOther.acao}`);
check("cors/preflight-same-ok", preflightSame.status === 204, `status=${preflightSame.status}`);
check("cors/preflight-lists-methods", /POST/.test(preflightSame.methods || ""), preflightSame.methods);

const shot = `${SHOT}/cors-live.png`;
await page.screenshot({ path: shot }).catch(() => {});
console.log(`  shot: ${shot}`);
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(0);