import { chromium } from 'playwright';
const [,, url, ...tabs] = process.argv;
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
await page.waitForTimeout(2000);
for (const tab of tabs) {
  const escaped = tab.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const loc = page.locator('button').filter({ hasText: new RegExp(`^${escaped}$`) }).first();
  if (await loc.count()) {
    await loc.click({ timeout: 5000 }).catch(e => console.log('click-err', tab, e.message));
    await page.waitForTimeout(1200);
    const name = tab.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    await page.screenshot({ path: `C:/Users/archi/AppData/Local/Temp/rayomand-live-tab-${name}.png`, fullPage: false });
    console.log('shot', tab);
  } else console.log('miss', tab);
}
await browser.close();
