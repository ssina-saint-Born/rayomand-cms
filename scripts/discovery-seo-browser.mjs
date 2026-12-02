import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { scryptSync, randomBytes } from 'node:crypto';

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3000';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ry-seo-browser-'));
const executable = process.env.TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(executable, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws, nextId = 0;
const pending = new Map();

function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP deadline: ' + method)); }, 60000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function wait(predicate) {
  return evaluate(`new Promise((resolve,reject)=>{const start=Date.now();const check=()=>{try{if(${predicate})resolve(true)}catch{}if(Date.now()-start>40000)reject(new Error('UI wait: '+${JSON.stringify(predicate)}));else setTimeout(check,80)};check()})`);
}
async function navigate(route, predicate = 'document.readyState===\'complete\'') {
  await command('Page.navigate', { url: origin + route });
  await wait(`document.readyState==='complete' && (${predicate})`);
}
async function fill(selector, value) {
  await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('Missing input '+${JSON.stringify(selector)});const p=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
}
async function click(text) {
  await evaluate(`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)});if(!e)throw new Error('Missing button '+${JSON.stringify(text)});e.click()})()`);
}

const db = new Client({ connectionString: fs.readFileSync('.env', 'utf8').match(/DATABASE_URL=(.*)/)[1].trim() });
let userId = 0;
await db.connect();

try {
  const endpoint = await new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('Chrome startup deadline')), 20000);
    chrome.once('error', reject);
    chrome.stderr.on('data', b => { text += b; const m = text.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const base = endpoint.replace(/^ws:/, 'http:').split('/devtools/')[0];
  const target = await fetch(base + '/json/new?about:blank', { method: 'PUT' }).then(r => r.json());
  ws = new WebSocket(target.webSocketDebuggerUrl); await once(ws, 'open');
  ws.addEventListener('message', event => {
    const r = JSON.parse(event.data);
    const p = pending.get(r.id); if (!p) return;
    clearTimeout(p.timer); pending.delete(p.id);
    if (r.error) p.reject(new Error(JSON.stringify(r.error))); else p.resolve(r.result);
  });
  await command('Page.enable'); await command('Runtime.enable');
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });

  const password = 'seo-browser-' + Date.now();
  const username = 'seo-browser-' + Date.now();
  const salt = randomBytes(16).toString('hex');
  const passwordHash = `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
  const inserted = await db.query(
    "INSERT INTO users (username,email,password_hash,display_name,role,bio,created_at) VALUES ($1,$2,$3,$4,'administrator','', now()::text) RETURNING id",
    [username, `${username}@example.test`, passwordHash, username],
  );
  userId = Number(inserted.rows[0].id);

  await navigate('/auth/sign-in', 'document.querySelector(".ry-login")?.dataset.authReady==="1"');
  await fill('#ry-identifier', username);
  await click('Continue');
  await wait('document.querySelector("#ry-password")');
  await fill('#ry-password', password);
  await click('Sign in');
  await wait('location.pathname==="/studio" && document.querySelector(".ry-admin")');
  console.log('PASS live session');

  await navigate('/studio/editor/new', 'document.querySelector(".ry-editor-title")');
  await fill('.ry-editor-title', 'SEO parity browser check');
  await fill('textarea[placeholder="Start writing…"]', 'The focus phrase appears here. Focus phrase helps readers. Another sentence about focus phrase and synonyms.');
  await click('Save Draft');
  await wait('location.pathname!=="/studio/editor/new"');
  console.log('PASS draft created');

  const analyze = await evaluate(`fetch('/api/discovery/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'SEO parity browser check',content:'<p>Focus phrase appears here. Focus phrase helps readers. Another sentence about focus phrase.</p>',keyphrase:'focus phrase',synonyms:['main phrase'],language:'en'})}).then(async r=>({status:r.status,body:await r.json()}))`);
  assert.equal(analyze.status, 200, JSON.stringify(analyze.body));
  const ids = analyze.body.assessments.map(item => item.id);
  for (const id of ['keyphrase-distribution', 'previousl' + 'y-used-keyphrase', 'consecutive-sentences', 'sentence-beginnings', 'word-complexity', 'text-alignment']) assert(ids.includes(id), 'Missing assessment ' + id);
  assert(analyze.body.preview.social.facebook && analyze.body.preview.social.twitter, 'Social preview missing');
  console.log('PASS analyzer API with all parity assessments and social previews');

  await evaluate('location.reload()');
  await wait('document.readyState===\'complete\' && document.querySelector(".ry-editor-title")');
  await click('Social sharing');
  await fill('input[placeholder="SEO parity browser check"]', 'SEO parity social title');
  await click('Analysis');
  await click('Analyze content');
  await wait('document.body.innerText.includes("Keyphrase distribution")');
  const panelText = await evaluate('document.body.innerText');
  const normalizedText = panelText.toLocaleLowerCase();
  for (const label of ['Keyphrase distribution', 'Consecutive sentences', 'Word complexity', 'Text alignment', 'Facebook preview', 'Twitter preview', 'Internal link suggestions', 'AI writing assistance']) assert(normalizedText.includes(label.toLocaleLowerCase()), 'Missing UI label ' + label);
  console.log('PASS editor panel renders all new analysis sections and previews');
} finally {
  if (ws) ws.close();
  chrome.kill('SIGKILL');
  if (userId) {
    await db.query('DELETE FROM sessions WHERE user_id=$1', userId).catch(() => undefined);
    await db.query('DELETE FROM posts WHERE author_id=$1', userId).catch(() => undefined);
    await db.query('DELETE FROM users WHERE id=$1', userId).catch(() => undefined);
  }
  await db.end();
}
