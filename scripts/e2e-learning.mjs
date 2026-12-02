import { chromium } from 'playwright';
import fs from 'fs';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
page.setDefaultTimeout(20000);
const results = [];
const snap = async (n) => { const p=`C:/Users/archi/AppData/Local/Temp/rayomand-e2e-learning-${n}.png`; await page.screenshot({path:p, fullPage:false}); return p; };
const rec = (s, ok, d, shot='') => { results.push({step:s, ok, detail:d, shot}); console.log(`${ok?'PASS':'FAIL'} ${s} :: ${d}`); };

try {
  await page.goto('http://localhost:3000/studio/learning', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2000);
  const title = `Live E2E Course ${Date.now()}`;
  const course = await page.evaluate(async (title) => {
    const r = await fetch('/api/learning/courses', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'save-course', title, summary:'E2E live course', description:'Created by live E2E test', status:'published', visibility:'public', level:'beginner', price:0})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, title);
  rec('learning-create-course', course.status===201, `status=${course.status} id=${course.body?.id} slug=${course.body?.slug||course.body?.error||''}`, await snap('created'));
  const courseId = course.body?.id, slug = course.body?.slug;

  // Reload studio and check course tab shows it
  await page.goto('http://localhost:3000/studio/learning', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2000);
  await page.locator('button').filter({hasText:/^courses$/}).first().click().catch(()=>{});
  await page.waitForTimeout(1800);
  const studioHas = (await page.content()).includes(title);
  rec('learning-studio-reload', studioHas, `visible=${studioHas}`, await snap('studio-courses'));

  // GET API reread
  const reread = await page.evaluate(async (id) => {
    const r = await fetch(`/api/learning/courses?id=${id}`);
    const b = await r.json();
    return {status:r.status, title: b?.course?.title, curriculum: Array.isArray(b?.curriculum)};
  }, courseId);
  rec('learning-api-reread', reread.status===200 && reread.title===title, `status=${reread.status} title=${reread.title}`);

  // Public listing
  await page.goto('http://localhost:3000/learn', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2500);
  const listed = (await page.content()).includes(title);
  rec('learning-public-list', listed, `listed=${listed}`, await snap('public-list'));

  // Public detail
  if (slug) {
    await page.goto(`http://localhost:3000/learn/${encodeURIComponent(slug)}`, {waitUntil:'domcontentloaded', timeout:25000});
    await page.waitForTimeout(2500);
    const detail = await page.evaluate(()=>document.body.innerText);
    rec('learning-public-detail', detail.includes(title), `hasTitle=${detail.includes(title)} url=${page.url()}`, await snap('public-detail'));
  } else rec('learning-public-detail', false, 'no slug');

  // Error: duplicate slug
  const dup = await page.evaluate(async ({title, slug}) => {
    const r = await fetch('/api/learning/courses', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'save-course', title: title+' dup', slug, status:'published', visibility:'public', level:'beginner'})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, {title, slug});
  rec('learning-duplicate-slug-error', dup.status>=400, `status=${dup.status} error=${dup.body?.error||''}`, await snap('dup-error'));

  // Error: missing title
  const bad = await page.evaluate(async () => {
    const r = await fetch('/api/learning/courses', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'save-course', title:'', status:'published'})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  });
  rec('learning-missing-title-error', bad.status>=400, `status=${bad.status} error=${bad.body?.error||''}`, await snap('title-error'));
} catch (e) {
  rec('learning-exception', false, String(e.message||e), await snap('exception'));
}
fs.writeFileSync('C:/Users/archi/AppData/Local/Temp/rayomand-e2e-learning.json', JSON.stringify(results,null,2));
await browser.close();
