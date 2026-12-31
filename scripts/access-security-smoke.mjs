import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.dirname(fileURLToPath(import.meta.url));
process.loadEnvFile(path.join(root, '..', '.env'));
delete process.env.DATABASE_URL_FILE;
const source = new URL(process.env.DATABASE_URL);
assert(['127.0.0.1', 'localhost'].includes(source.hostname), 'Tests require local PostgreSQL.');
const dbName = `ry_test_${randomBytes(8).toString('hex')}`;
const control = new pg.Pool({ connectionString: source.href });
await control.query(`CREATE DATABASE "${dbName}"`);
source.pathname = '/' + dbName;
const testDb = new pg.Pool({ connectionString: source.href });
const port = Number(process.env.TEST_PORT || 3007);
const origin = `http://127.0.0.1:${port}`;
const parseTimeoutMs = (raw, fallback) => { const n = Number(raw); return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback; };
const STARTUP_TIMEOUT_MS = parseTimeoutMs(process.env.TEST_STARTUP_TIMEOUT_MS, 60_000);
const SETUP_TIMEOUT_MS = parseTimeoutMs(process.env.TEST_SETUP_TIMEOUT_MS, 180_000);
let app;
let output = '';

async function start(trustedProxies = '') {
  output = '';
  app = spawn(process.execPath, [path.join(root, '..', 'node_modules/next/dist/bin/next'), process.env.TEST_PRODUCTION === '1' ? 'start' : 'dev', '-p', String(port)], {
    cwd: path.join(root, '..'),
    env: {
      ...process.env,
      DATABASE_URL: source.href,
      DATABASE_URL_FILE: '',
      PORT: String(port),
      NEXT_DIST_DIR: process.env.TEST_DIST_DIR || '.next-qa',
      RAYOMAND_INTERNAL_ORIGIN: origin,
      RAYOMAND_TRUSTED_PROXIES: trustedProxies,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Next startup deadline after ${STARTUP_TIMEOUT_MS}ms\n${output.slice(-4000)}`)), STARTUP_TIMEOUT_MS);
    app.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    app.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Next exited: ${code}\n${output.slice(-4000)}`));
    });
    const capture = chunk => {
      output += chunk.toString();
      if (output.length > 250000) output = output.slice(-150000);
      if (output.includes('Ready in')) {
        clearTimeout(timer);
        resolve();
      }
    };
    app.stdout.on('data', capture);
    app.stderr.on('data', capture);
  });
  const setupStartedAt = Date.now();
  let setup;
  try {
    setup = await fetch(origin + '/api/auth/setup', { signal: AbortSignal.timeout(SETUP_TIMEOUT_MS) });
  } catch (error) {
    const elapsedMs = Date.now() - setupStartedAt;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Setup migration request failed after ${elapsedMs}ms (timeout ${SETUP_TIMEOUT_MS}ms): ${reason}\n${output.slice(-8000)}`);
  }
  const setupBody = await setup.text();
  if (!setup.ok || !setup.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`Setup migration request failed (${setup.status}, ${setup.headers.get('content-type')}): ${setupBody.slice(0,1000)}\n${output.slice(-8000)}`);
  }
  await waitFor(async () => {
    try {
      return (await testDb.query('SELECT 1 FROM schema_migrations WHERE version=30')).rowCount === 1;
    } catch {
      return false;
    }
  }, 'Database migrations did not finish: ' + output.slice(-4000), 60000);
}

async function stop() {
  if (app && app.exitCode === null) {
    const exited = once(app, 'exit');
    app.kill();
    await exited;
  }
  app = null;
}

async function waitFor(check, message = 'Condition was not met', timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(message);
}

function makeClient(initialCookies = new Map()) {
  const jar = new Map(initialCookies);
  const storeCookies = (response) => {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const key = pair.slice(0, eq).trim();
      if (!key) continue;
      jar.set(key, pair.slice(eq + 1));
    }
  };
  // Priority 2 — a real browser never posts without the double-submit CSRF
  // token, so this client fetches one the way the app does and echoes it back.
  const csrfHeader = async (extraHeaders) => {
    if (Object.entries(extraHeaders).some(([key, value]) => key.toLowerCase() === 'x-csrf-token' && String(value ?? '').trim() !== '')) return extraHeaders;
    const response = await fetch(origin + '/api/csrf', {
      // The cookie jar must travel with this call too, or the middleware hands
      // back a brand-new device cookie and the test loses its identity.
      headers: { Origin: origin, ...(jar.size ? { Cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; ') } : {}) },
    });
    storeCookies(response);
    if (!response.ok) throw new Error(`CSRF token request failed: ${response.status} ${response.statusText}`);
    const body = await response.json().catch(() => ({}));
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token) throw new Error('CSRF token response did not include a token.');
    return { ...extraHeaders, 'x-csrf-token': token };
  };
  return {
    jar,
    async request(url, method = 'GET', body, extraHeaders = {}, opts = {}) {
      const skipCsrf = ['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase()) || opts.skipCsrf === true;
      const headers = skipCsrf ? extraHeaders : await csrfHeader(extraHeaders);
      const response = await fetch(origin + url, {
        method,
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
          ...(jar.size ? { Cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; ') } : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      storeCookies(response);
      const text = await response.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data, text, headers: response.headers };
    },
  };
}

async function anonymous() {
  const client = makeClient();
  const response = await client.request('/auth/sign-in');
  assert.equal(response.status, 200, response.text);
  assert.match(client.jar.get('access_client') || '', /^v1\.[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/);
  return client;
}

function jwtPayload(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

function clientHash(client) {
  const token = client.jar.get('access_client').split('.')[1];
  return createHash('sha256').update(token).digest('base64url');
}

async function issue(client, mobile, extraBody = {}, extraHeaders = {}) {
  const response = await client.request('/api/access/authenticate', 'POST', { identifier: mobile, ...extraBody }, extraHeaders);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.data.success, true, response.text);
  assert(response.data.data.jwt, response.text);
  const normalized = mobile.replace(/^0/, '+98');
  const code = await waitFor(() => {
    const line = output.split('\n').findLast(entry => entry.includes('[rayomand:sms]') && entry.includes(normalized));
    return line?.split(':').at(-1).match(/\d{4,6}/)?.[0] || null;
  }, `OTP log not captured for ${mobile}: ${output.slice(-3000)}`);
  return { jwt: response.data.data.jwt, code };
}

async function otpRow(id) {
  return (await testDb.query('SELECT * FROM access_otp WHERE id=$1', [id])).rows[0];
}

async function pass(name, work) {
  await work();
  console.log(`PASS ${name}`);
}

try {
  await start();
  await testDb.query(
    "INSERT INTO options (name,value) VALUES ('access_sms',$1) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value",
    [JSON.stringify({ gateway: 'logger', message_code: 'کد تایید شما: {{otp}}' })],
  );

  await pass('OTP replay retains scope and type, device binding and endpoint binding', async () => {
    const a = await anonymous();
    const b = await anonymous();
    const first = await issue(a, '09121234567');
    const replay = await issue(a, '09121234567');
    const firstPayload = jwtPayload(first.jwt);
    const replayPayload = jwtPayload(replay.jwt);
    assert.match(replay.code, /^\d{4,6}$/);
  assert.equal(replayPayload.otp_id, firstPayload.otp_id);
    assert.equal(replayPayload.otp_type, 'register');
    const row = await otpRow(replayPayload.otp_id);
    assert.equal(row.type, 'register');
    assert.equal(row.scope, 'register');
    assert.equal(row.client_hash, clientHash(a));

    const wrongEndpoint = await a.request('/api/access/auth/forgot/verify', 'POST', { jwt: replay.jwt, code: replay.code });
    assert.equal(wrongEndpoint.status, 400);
    const wrongDevice = await b.request('/api/access/login/otp', 'POST', { jwt: replay.jwt, code: replay.code });
    assert.equal(wrongDevice.status, 400);
    assert.equal((await otpRow(row.id)).verified_at, null);
    const correct = await a.request('/api/access/login/otp', 'POST', { jwt: replay.jwt, code: replay.code });
    assert.equal(correct.status, 200, correct.text);
    assert(correct.headers.getSetCookie().some(cookie => cookie.startsWith('rm_session=')));
  });

  await pass('signed access cookies rotate once and legacy cookies cannot verify OTPs', async () => {
    const valid = await anonymous();
    const signed = valid.jar.get('access_client');
    const replay = await valid.request('/auth/sign-in');
    assert.equal(replay.status, 200);
    assert.equal(valid.jar.get('access_client'), signed);
    assert(!replay.headers.getSetCookie().some(cookie => cookie.startsWith('access_client=')));

    const tampered = makeClient(new Map([['access_client', `v1.${'0'.repeat(64)}.${'A'.repeat(43)}`]]));
    const rotated = await tampered.request('/auth/sign-in');
    assert.equal(rotated.status, 200);
    assert.match(tampered.jar.get('access_client'), /^v1\./);
    assert.notEqual(tampered.jar.get('access_client'), `v1.${'0'.repeat(64)}.${'A'.repeat(43)}`);

    const legacy = makeClient(new Map([['access_client', 'legacy-device-token']]));
    const legacyResponse = await legacy.request('/auth/sign-in');
    assert.equal(legacyResponse.status, 200);
    const migrated = legacy.jar.get('access_client');
    assert.match(migrated, /^v1\./);
    const otp = await issue(legacy, '09121234568');
    const stale = makeClient(new Map([['access_client', 'legacy-device-token']]));
    assert.equal((await stale.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 400);
    assert.equal((await otpRow(jwtPayload(otp.jwt).otp_id)).verified_at, null);
    assert.equal((await legacy.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 200);
  });

  await pass('OTP database scope and type must both match the signed token', async () => {
    const client = await anonymous();
    const otp = await issue(client, '09121234569');
    const id = jwtPayload(otp.jwt).otp_id;
    await testDb.query("UPDATE access_otp SET scope='forget' WHERE id=$1", [id]);
    assert.equal((await client.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 400);
    await testDb.query("UPDATE access_otp SET scope='register',type='forget' WHERE id=$1", [id]);
    assert.equal((await client.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 400);
    assert.equal((await otpRow(id)).verified_at, null);
  });

  await pass('forgot-password OTP cannot be consumed by the login endpoint', async () => {
    const client = await anonymous();
    const otp = await issue(client, '09121234567', { forget: 1 });
    assert.equal(jwtPayload(otp.jwt).otp_type, 'forget');
    assert.equal((await client.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 400);
    const response = await client.request('/api/access/auth/forgot/verify', 'POST', { jwt: otp.jwt, code: otp.code });
    assert.equal(response.status, 200, response.text);
    assert(response.data.data.reset_key);
  });

  await pass('untrusted forwarding headers cannot select or block the client IP', async () => {
    const client = await anonymous();
    const otp = await issue(client, '09121234570', {}, { 'X-Forwarded-For': '198.51.100.7', 'X-Real-IP': '203.0.113.9' });
    const row = await otpRow(jwtPayload(otp.jwt).otp_id);
    assert.match(row.ip_address, /^c:/);
    assert.notEqual(row.ip_address, '198.51.100.7');
    assert.notEqual(row.ip_address, '203.0.113.9');
  });

  await pass('middleware strips spoofed internal identity and language headers', async () => {
    const owner = await anonymous();
    const other = await anonymous();
    const spoofed = {
      'x-rm-content-language': 'fa',
      'x-rm-path': '/read/secret',
      'x-rm-access-client': other.jar.get('access_client'),
      'x-rm-internal': '1',
    };
    assert.equal((await owner.request('/', 'GET', undefined, spoofed)).status, 200);
    const otp = await issue(owner, '09121234571', {}, spoofed);
    const row = await otpRow(jwtPayload(otp.jwt).otp_id);
    assert.equal(row.client_hash, clientHash(owner));
    assert.equal((await other.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 400);
    assert.equal((await owner.request('/api/access/login/otp', 'POST', { jwt: otp.jwt, code: otp.code })).status, 200);

    const noSession = makeClient();
    assert.equal((await noSession.request('/api/access/settings', 'GET', undefined, { 'x-rm-internal': '1' })).status, 401);
    const publicMap = await makeClient().request('/api/public/slug-map');
    const internalMap = await makeClient().request('/api/public/slug-map', 'GET', undefined, { 'x-rm-internal': '1' });
    assert.equal(publicMap.status, 200);
    assert.deepEqual(internalMap.data, publicMap.data);

    const fakeProof = 'v1.1700000000.' + 'A'.repeat(43);
    assert.equal((await owner.request('/api/discovery/redirect-hits', 'POST', {}, { 'x-rm-internal': '1' }, { skipCsrf: true })).status, 403);
    assert.equal((await owner.request('/api/discovery/redirect-hits', 'POST', {}, { 'x-rm-internal': '1', 'x-rm-discovery-proof': fakeProof }, { skipCsrf: true })).status, 403);
    assert.equal((await owner.request('/api/security/2fa', 'POST', {}, { 'x-rm-internal': '1', 'x-rm-discovery-proof': fakeProof }, { skipCsrf: true })).status, 403);
  });

  await pass('inactive language prefixes stay removed and slug-map fetches ignore Host poisoning', async () => {
    const stamp = new Date().toISOString();
    for (const [slug, active] of [['en', 1], ['fa', 1], ['zz', 0]]) {
      await testDb.query(
        'INSERT INTO languages (name,slug,locale,is_rtl,flag_code,position,active,created_at) VALUES ($1,$1,$1,0,$1,0,$2,$3) ON CONFLICT (slug) DO UPDATE SET active=EXCLUDED.active',
        [slug, active, stamp],
      );
    }
    await testDb.query("INSERT INTO options (name,value) VALUES ('default_language','en'),('site_url',$1) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value", [origin]);
    const author = (await testDb.query(
      "INSERT INTO users (username,email,password_hash,display_name,role,created_at) VALUES ('routing-author','routing-author@example.test','unused','Routing author','subscriber',$1) RETURNING id",
      [stamp],
    )).rows[0].id;
    const post = (await testDb.query(
      "INSERT INTO posts (type,title,slug,content,status,author_id,lang,translation_id,created_at,updated_at,published_at) VALUES ('post','Routing post','routing-post','[]','publish',$1,'en',0,$2,$2,$2) RETURNING id",
      [author, stamp],
    )).rows[0].id;
    await testDb.query('UPDATE posts SET translation_id=$1 WHERE id=$1', [post.id]);
    await stop();
    await start();

    const cold = await makeClient().request('/fa', 'GET', undefined, { Host: 'evil.test', 'X-Forwarded-Host': 'evil.test' });
    assert.equal(cold.status, 200, cold.text.slice(0, 500));
    assert(!/^https?:\/\/evil\.test/i.test(cold.headers.get('location') || ''));
    assert.equal((await makeClient().request('/fa/read/routing-post')).status, 200);
    assert.equal((await makeClient().request('/zz/read/routing-post')).status, 404);
    assert.equal((await makeClient().request('/read/routing-post')).status, 200);
    const map = (await makeClient().request('/api/public/slug-map')).data;
    assert(Object.hasOwn(map, 'en'));
    assert(Object.hasOwn(map, 'fa'));
    assert(!Object.hasOwn(map, 'zz'));
  });

  await stop();
  await start('10.0.0.0/8,127.0.0.1/32');

  await pass('trusted X-Forwarded-For chains resolve left to right and X-Real-IP is ignored', async () => {
    const forwarded = await anonymous();
    const first = await issue(forwarded, '09121234572', {}, { 'X-Forwarded-For': '198.51.100.7, 10.0.0.2' });
    assert.equal((await otpRow(jwtPayload(first.jwt).otp_id)).ip_address, '198.51.100.7');

    await testDb.query("INSERT INTO access_blocks (identifier,blocked_until,created_at) VALUES ('203.0.113.9',NULL,$1)", [new Date().toISOString()]);
    const realOnly = await anonymous();
    const second = await issue(realOnly, '09121234573', {}, { 'X-Real-IP': '203.0.113.9', 'X-Forwarded-For': '203.0.113.10' });
    const secondIp = (await otpRow(jwtPayload(second.jwt).otp_id)).ip_address;
    assert.match(secondIp, /^c:/);
    assert.notEqual(secondIp, '203.0.113.9');

    const untrusted = await anonymous();
    const third = await issue(untrusted, '09121234574', {}, { 'X-Forwarded-For': '198.51.100.8, 203.0.113.10' });
    assert.match((await otpRow(jwtPayload(third.jwt).otp_id)).ip_address, /^c:/);
  });

  await pass('Telegram HMAC freshness, persistent replay and concurrent first login', async () => {
    const telegram = spawn(process.execPath, [path.join(root, 'access-telegram-smoke.mjs')], {
      cwd: path.join(root, '..'),
      env: { ...process.env, DATABASE_URL: source.href, DATABASE_URL_FILE: '', ACCESS_BASE: origin },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let telegramOutput = '';
    telegram.stdout.on('data', chunk => { telegramOutput += chunk.toString(); });
    telegram.stderr.on('data', chunk => { telegramOutput += chunk.toString(); });
    const [code] = await once(telegram, 'exit');
    assert.equal(code, 0, telegramOutput);
    assert(!telegramOutput.includes('FAIL'), telegramOutput);
  });
} finally {
  await stop();
  await testDb.end();
  await control.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await control.end();
}
