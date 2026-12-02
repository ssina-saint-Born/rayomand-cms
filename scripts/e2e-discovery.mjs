import { chromium } from 'playwright';
import fs from 'fs';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().includes('localhost:3000')) || context.pages()[0];
page.setDefaultTimeout(20000);
const results = [];
const snap = async (n) => { const p=`C:/Users/archi/AppData/Local/Temp/rayomand-e2e-discovery-${n}.png`; await page.screenshot({path:p, fullPage:false}); return p; };
const rec = (s, ok, d, shot='') => { results.push({step:s, ok, detail:d, shot}); console.log(`${ok?'PASS':'FAIL'} ${s} :: ${d}`); };

try {
  await page.goto('http://localhost:3000/studio/discovery', {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2000);
  const origin = `/live-e2e-${Date.now()}`;

  // Create redirect
  const create = await page.evaluate(async (origin) => {
    const r = await fetch('/api/discovery/redirects', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({origin, target:'/learn', status_code:301, format:'exact', query_policy:'preserve', enabled:true, lang:'', priority:0, append_query:''})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, origin);
  rec('discovery-create-redirect', create.status===200, `status=${create.status} id=${create.body?.id} origin=${create.body?.origin||create.body?.error||''}`, await snap('redirect-created'));
  const redirectId = create.body?.id;

  // Re-read
  const list = await page.evaluate(async (origin) => {
    const r = await fetch('/api/discovery/redirects'); const b = await r.json();
    return {status:r.status, found: Array.isArray(b) && b.some(x=>x.origin===origin)};
  }, origin);
  rec('discovery-reread-redirect', list.status===200 && list.found, `status=${list.status} found=${list.found}`, await snap('redirect-reread'));

  // Public redirect behavior
  await page.goto(`http://localhost:3000${origin}`, {waitUntil:'domcontentloaded', timeout:25000});
  await page.waitForTimeout(2500);
  const urlAfter = page.url();
  rec('discovery-public-redirect', urlAfter.includes('/learn'), `url=${urlAfter}`, await snap('redirect-public'));

  // Update redirect target
  const update = await page.evaluate(async ({id, origin}) => {
    const r = await fetch('/api/discovery/redirects', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({id, origin, target:'/assembly', status_code:302, format:'exact', query_policy:'preserve', enabled:true, lang:'', priority:0, append_query:''})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  }, {id: redirectId, origin});
  rec('discovery-update-redirect', update.status===200 && update.body?.target==='/assembly', `status=${update.status} target=${update.body?.target||update.body?.error||''}`, await snap('redirect-updated'));

  // Invalid origin error
  const bad = await page.evaluate(async () => {
    const r = await fetch('/api/discovery/redirects', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({origin:'javascript:alert(1)', target:'/learn', status_code:301, format:'exact', query_policy:'preserve', enabled:true, lang:''})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  });
  rec('discovery-invalid-origin-error', bad.status>=400, `status=${bad.status} error=${bad.body?.error||''}`, await snap('redirect-error'));

  // Content plan create
  const plan = await page.evaluate(async () => {
    const r = await fetch('/api/discovery/plans', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({title:'Live E2E Plan', brief:'Plan from live test', lang:'en', status:'draft', items:[{title:'Item 1', intent:'informational', primary_keyphrase:'rayomand test', supporting_keyphrases:['cms'], outline:['intro'], internal_links:['/learn']}]})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  });
  rec('discovery-create-plan', plan.status===201, `status=${plan.status} id=${plan.body?.id} error=${plan.body?.error||''}`, await snap('plan-created'));

  const plans = await page.evaluate(async () => {
    const r = await fetch('/api/discovery/plans'); const b=await r.json();
    return {status:r.status, found:Array.isArray(b)&&b.some(x=>x.title==='Live E2E Plan')};
  });
  rec('discovery-reread-plan', plans.status===200 && plans.found, `status=${plans.status} found=${plans.found}`, await snap('plan-reread'));

  // Plan validation error
  const badPlan = await page.evaluate(async () => {
    const r = await fetch('/api/discovery/plans', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({title:'', brief:'x', status:'draft', items:[]})});
    return {status:r.status, body: await r.json().catch(()=>null)};
  });
  rec('discovery-plan-validation-error', badPlan.status>=400, `status=${badPlan.status} error=${badPlan.body?.error||''}`, await snap('plan-error'));

} catch (e) {
  rec('discovery-exception', false, String(e.message||e), await snap('exception'));
}
fs.writeFileSync('C:/Users/archi/AppData/Local/Temp/rayomand-e2e-discovery.json', JSON.stringify(results,null,2));
await browser.close();
