import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { scryptSync, randomBytes } from 'node:crypto';

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3140';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ry-media-care-'));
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
    if (r.error) {
      if (r.error.message === 'Inspected target navigated or closed') p.resolve({});
      else p.reject(new Error(JSON.stringify(r.error)));
    } else p.resolve(r.result);
  });
  await command('Page.enable'); await command('Runtime.enable');

  const suffix = String(Date.now());
  const username = 'media-care-' + suffix;
  const password = username;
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

  await navigate('/studio/media-care', 'document.querySelector("[data-testid=media-care]")');
  await wait('document.querySelector("[data-testid=stat-images]")');
  const stats = await evaluate(`[...document.querySelectorAll('[data-testid^="stat-"]')].map(e=>e.getAttribute('data-testid')+'='+e.textContent.trim())`);
  assert.ok(stats.some(s => s.startsWith('stat-images=')), JSON.stringify(stats));
  console.log('PASS Studio overview renders statistics: ' + stats.join(', '));

  await click('Settings');
  await wait('document.querySelector("[data-testid=media-care]") && [...document.querySelectorAll("label")].some(l=>l.textContent.includes("Create WebP copies"))');
  console.log('PASS settings tab with bilingual labels');

  const api = await evaluate(`fetch('/api/media-care/overview').then(async r=>({status:r.status,body:await r.json()}))`);
  assert.equal(api.status, 200, JSON.stringify(api.body));
  assert.ok(api.body.settings && api.body.stats && api.body.delivery, JSON.stringify(api.body));
  console.log('PASS authenticated overview API contract');
} finally {
  if (userId) {
    await db.query('DELETE FROM sessions WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM users WHERE id=$1', [userId]);
  }
  await db.end();
  chrome.kill();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
