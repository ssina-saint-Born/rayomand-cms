import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
page.setDefaultTimeout(15000);
const log = [];
const snap = async (name) => { const p=`C:/Users/archi/AppData/Local/Temp/rayomand-live-${name}.png`; await page.screenshot({path:p, fullPage:false}); log.push(['snap',name,p,page.url()]); };
await page.goto('http://localhost:3000/studio/assembly', {waitUntil:'domcontentloaded', timeout:25000});
await page.waitForTimeout(2000); await snap('assembly-overview');
for (const tab of ['Forums','Topic prefixes','Members','Groups','Settings']) {
  const btn = page.getByRole('button', {name: tab, exact:true}).first();
  if (await btn.count()) { await btn.click().catch(()=>{}); await page.waitForTimeout(1200); await snap(`assembly-${tab.toLowerCase().replace(/\s+/g,'-')}`); }
}
console.log(JSON.stringify(log));
await browser.close();
