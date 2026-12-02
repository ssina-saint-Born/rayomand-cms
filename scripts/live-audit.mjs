import { chromium } from 'playwright';
import fs from 'fs';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
const targets = [
  ['assembly', 'http://localhost:3000/studio/assembly'],
  ['learning', 'http://localhost:3000/studio/learning'],
  ['discovery', 'http://localhost:3000/studio/discovery'],
  ['media-care', 'http://localhost:3000/studio/media-care'],
];
for (const [name, url] of targets) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(e => console.log('ERR', name, e.message));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `C:/Users/archi/AppData/Local/Temp/rayomand-live-${name}-full.png`, fullPage: true });
  const info = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    h: [...document.querySelectorAll('h1,h2,h3')].slice(0, 25).map(e => e.innerText.trim()).filter(Boolean),
    buttons: [...document.querySelectorAll('button')].slice(0, 60).map(b => b.innerText.trim().replace(/\s+/g, ' ')).filter(Boolean),
    nav: [...document.querySelectorAll('a')].slice(0, 80).map(a => ({ t: a.innerText.trim().replace(/\s+/g, ' ').slice(0, 60), href: a.getAttribute('href') })).filter(a => a.t),
    tables: [...document.querySelectorAll('table')].length,
    alerts: [...document.querySelectorAll('[role="alert"], .error, .ry-notice')].map(e => e.innerText.trim()).filter(Boolean),
  }));
  fs.writeFileSync(`C:/Users/archi/AppData/Local/Temp/rayomand-live-${name}.json`, JSON.stringify(info, null, 2));
  console.log('OK', name, info.url);
}
await browser.close();
