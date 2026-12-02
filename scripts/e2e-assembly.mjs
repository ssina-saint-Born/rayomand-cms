import { chromium } from 'playwright';
import fs from 'fs';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
page.setDefaultTimeout(20000);
const results = [];
const snap = async (name) => { const p=`C:/Users/archi/AppData/Local/Temp/rayomand-e2e-${name}.png`; await page.screenshot({path:p, fullPage:false}); return p; };
const rec = (step, ok, detail, shot='') => { results.push({step, ok, detail, shot}); console.log(`${ok?'PASS':'FAIL'} ${step} :: ${detail}`); };

try {
  // 1) Create forum via admin API
  await page.goto('http://localhost:3000/studio/assembly', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2000);
  const forumName = `Live Test Forum ${Date.now()}`;
  const createForum = await page.evaluate(async (name) => {
    const r = await fetch('/api/assembly', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'create-forum', title:name, description:'E2E live forum', status:'active', layout:'discussions'})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, forumName);
  rec('assembly-create-forum', createForum.status===201 || createForum.status===200, `status=${createForum.status} id=${createForum.body?.id} title=${createForum.body?.title||''}`, await snap('assembly-forum-created'));
  const forumId = createForum.body?.id;
  const forumSlug = createForum.body?.slug;

  // 2) Reload studio and verify forum appears
  await page.goto('http://localhost:3000/studio/assembly', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2000);
  await page.locator('button').filter({hasText:/^Forums$/}).first().click().catch(()=>{});
  await page.waitForTimeout(1500);
  const forumVisible = await page.content().then(c=>c.includes(forumName));
  rec('assembly-forum-reload-visible', forumVisible, `found=${forumVisible}`, await snap('assembly-forum-visible'));

  // 3) Create topic via API
  const topicTitle = `Live E2E Topic ${Date.now()}`;
  const createTopic = await page.evaluate(async ({forumId, title}) => {
    const r = await fetch('/api/assembly/topics', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'create-topic', forumId, title, body:'<p>This is a live E2E topic body.</p>', topicType:'normal'})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, {forumId, title: topicTitle});
  rec('assembly-create-topic', createTopic.status===201, `status=${createTopic.status} id=${createTopic.body?.id} slug=${createTopic.body?.slug||createTopic.body?.error||''}`, await snap('assembly-topic-created'));
  const topicId = createTopic.body?.id;
  const topicSlug = createTopic.body?.slug;

  // 4) Reply to topic
  const reply = await page.evaluate(async ({topicId}) => {
    const r = await fetch('/api/assembly/topics', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'reply', topicId, body:'<p>Live E2E reply</p>'})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, {topicId});
  rec('assembly-reply', reply.status===201, `status=${reply.status} postId=${reply.body?.id||reply.body?.error||''}`, await snap('assembly-reply-created'));

  // 5) Reload topic in studio/public
  if (topicSlug) {
    await page.goto(`http://localhost:3000/assembly/t/${encodeURIComponent(topicSlug)}`, {waitUntil:'domcontentloaded', timeout:25000});
    await page.waitForTimeout(2500);
    const pageText = await page.evaluate(()=>document.body.innerText);
    const hasTitle = pageText.includes(topicTitle);
    const hasReply = pageText.includes('Live E2E reply');
    rec('assembly-public-topic', hasTitle && hasReply, `title=${hasTitle} reply=${hasReply} url=${page.url()}`, await snap('assembly-public-topic'));
  } else {
    rec('assembly-public-topic', false, 'no topic slug', await snap('assembly-public-topic-missing'));
  }

  // 6) Error case - missing title
  const bad = await page.evaluate(async ({forumId}) => {
    const r = await fetch('/api/assembly/topics', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'create-topic', forumId, title:'', body:'<p>no title</p>'})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, {forumId});
  rec('assembly-validation-error', bad.status>=400, `status=${bad.status} error=${bad.body?.error||''}`, await snap('assembly-validation-error'));

  // 7) Community public listing
  await page.goto('http://localhost:3000/assembly', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2500);
  const commText = await page.evaluate(()=>document.body.innerText);
  rec('assembly-public-community', commText.toLowerCase().includes('live test forum') || commText.includes(forumName), `containsForum=${commText.includes(forumName)}`, await snap('assembly-public-community'));

} catch (e) {
  rec('assembly-exception', false, String(e.message||e), await snap('assembly-exception'));
}
fs.writeFileSync('C:/Users/archi/AppData/Local/Temp/rayomand-e2e-assembly.json', JSON.stringify(results,null,2));
await browser.close();
