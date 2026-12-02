import { chromium } from 'playwright';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
const r = await page.evaluate(async () => {
  const forum = await (await fetch('/api/assembly?view=forums')).json();
  const f = forum.find(x=>String(x.title||'').includes('Live Test Forum')) || forum[0];
  const resp = await fetch('/api/assembly/topics', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({action:'create-topic', forumId:f.id, title:'Debug Topic '+Date.now(), body:'<p>body</p>', topicType:'normal'})});
  return {status:resp.status, body: await resp.text()};
});
console.log(r.status);
console.log(r.body);
await browser.close();
