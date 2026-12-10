import { chromium } from "playwright";

const BASE = "http://localhost:3000";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes("localhost:3000")) || ctx.pages()[0];
page.setDefaultTimeout(20000);
page.setViewportSize({ width: 1440, height: 900 });

page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE-ERR", m.text().slice(0, 200)); });
page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 200)));
page.on("response", async (r) => {
  if (r.url().includes("/api/auth/setup")) {
    console.log("SETUP", r.status(), (await r.text()).slice(0, 200));
  }
});

await page.goto(`${BASE}/auth/sign-in`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(4000);
const state = await page.evaluate(() => ({
  ready: document.querySelector(".ry-login")?.dataset.authReady,
  btnDisabled: document.querySelector("button[type=submit].rm-btn-primary")?.disabled,
  buttons: [...document.querySelectorAll("button")].map((b) => `${(b.textContent || "").trim()}|disabled=${b.disabled}`),
}));
console.log(JSON.stringify(state, null, 1));
process.exit(0);