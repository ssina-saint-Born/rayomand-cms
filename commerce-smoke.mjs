import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import pg from 'pg';

const root = path.dirname(fileURLToPath(import.meta.url));
process.loadEnvFile(path.join(root, '.env'));
const source = new URL(process.env.DATABASE_URL);
assert(['127.0.0.1', 'localhost'].includes(source.hostname), 'Tests require local PostgreSQL.');
const dbName = `ry_test_${randomBytes(8).toString('hex')}`;
const control = new pg.Pool({ connectionString: source.href });
await control.query(`CREATE DATABASE "${dbName}"`);
source.pathname = '/' + dbName;
const testDb = new pg.Pool({ connectionString: source.href });
const port = Number(process.env.TEST_PORT || 3003);
const origin = `http://localhost:${port}`;
const setupToken = randomBytes(32).toString('hex');
const password = randomBytes(20).toString('hex');
const cookies = new Map();
const files = [0, 1].map(i => path.join(root, 'public/downloads', `${dbName}-${i}.txt`));
let app;
const billing = { first_name: 'Test', last_name: 'Owner', email: 'owner@example.test', address_1: 'Test address', city: 'Test city', country: 'US', phone: '09120000000' };
const mailCredentials = { address: 'buyer@example.test', password: 'buyer-secret-123456' };
for (const [i, file] of files.entries()) fs.writeFileSync(file, `PostgreSQL test file ${i}`, { flag: 'wx' });

async function start() {
  app = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), process.env.TEST_PRODUCTION === '1' ? 'start' : 'dev', '-p', String(port)], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: source.href, SETUP_TOKEN: setupToken, PORT: String(port), NEXT_DIST_DIR: process.env.TEST_DIST_DIR || '.next-qa' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Next startup deadline')), 60000);
    app.once('error', reject);
    app.once('exit', code => reject(new Error(`Next exited: ${code}`)));
    app.stdout.on('data', b => { if (b.toString().includes('Ready in')) { clearTimeout(timer); resolve(); } });
    app.stderr.on('data', b => process.stderr.write(b));
  });
}
async function stop() {
  if (app && app.exitCode === null) { const exited = once(app, 'exit'); app.kill(); await exited; }
}
async function request(url, method = 'GET', body, anonymous = false, extraHeaders = {}) {
  const r = await fetch(origin + url, { method, headers: { 'Content-Type': 'application/json', ...(!anonymous ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...extraHeaders }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!anonymous) for (const cookie of r.headers.getSetCookie()) { const [k, ...v] = cookie.split(';')[0].split('='); cookies.set(k, v.join('=')); }
  const data = r.headers.get('content-type')?.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
  return { status: r.status, data, headers: r.headers };
}
async function api(url, method = 'GET', body) {
  const r = await request(url, method, body);
  assert(r.status < 400, `${method} ${url}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function pass(name, work) { await work(); console.log(`PASS ${name}`); }
async function waitFor(check, message = 'Condition was not met', timeout = 3000) {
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
  const clientRequest = async (url, method = 'GET', body, anonymous = false, extraHeaders = {}) => {
    const r = await fetch(origin + url, { method, headers: { 'Content-Type': 'application/json', ...(!anonymous ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...extraHeaders }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!anonymous) for (const cookie of r.headers.getSetCookie()) { const [k, ...v] = cookie.split(';')[0].split('='); jar.set(k, v.join('=')); }
    const data = r.headers.get('content-type')?.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  };
  return {
    jar,
    request: clientRequest,
    async api(url, method = 'GET', body) {
      const r = await clientRequest(url, method, body);
      assert(r.status < 400, `${method} ${url}: ${r.status} ${JSON.stringify(r.data)}`);
      return r.data;
    },
  };
}
async function loginClient(username) {
  const client = makeClient();
  const result = await client.request('/api/auth/login', 'POST', { username, password });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return client;
}
async function translationImport(client, filename, content, lang = 'fa', apply = true) {
  const form = new FormData();
  form.append('file', new Blob([content], { type: filename.endsWith('.po') ? 'text/plain' : 'application/xml' }), filename);
  form.append('lang', lang);
  if (apply) form.append('apply', '1');
  const r = await fetch(origin + '/api/content/translations/import', {
    method: 'POST',
    headers: { Cookie: [...client.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    body: form,
  });
  for (const cookie of r.headers.getSetCookie()) { const [k, ...v] = cookie.split(';')[0].split('='); client.jar.set(k, v.join('=')); }
  const data = r.headers.get('content-type')?.includes('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer());
  return { status: r.status, data };
}
async function downloadSettings(patch) { return api('/api/downloads/settings', 'POST', patch); }
async function shopSettings(patch) { return api('/api/commerce/settings', 'POST', patch); }
async function product(name, patch = {}) { return api('/api/commerce/products', 'POST', { name, slug: name, status: 'publish', regular_price: 0, virtual: true, downloadable: true, files: files.map((f, i) => ({ name: `file-${i}.txt`, file: '/downloads/' + path.basename(f) })), ...patch }); }
async function download(id, extra = {}, anonymous = false) { return request('/api/downloads/download', 'POST', { product_id: id, email: billing.email, ...extra }, anonymous); }

try {
  await start();
  await pass('native routes, protected studio and removed legacy addresses', async () => {
    const studio = await fetch(origin + '/studio', { redirect: 'manual' });
    assert.equal(studio.status, 307);
    assert.equal(new URL(studio.headers.get('location'), origin).pathname, '/auth/sign-in');
    for (const route of ['/auth/sign-in', '/collection', '/basket', '/purchase', '/account', '/files/access', '/files/ready', '/journal/feed']) {
      assert.equal((await request(route, 'GET', undefined, true)).status, 200, route);
    }
    for (const route of ['/rm-login', '/rm-admin', '/rm-admin/woo/products', '/api/wp/v2/posts', '/api/wc/v3/products', '/api/wc/store/products', '/shop', '/product/test', '/cart', '/checkout', '/my-account', '/order-received/1', '/download-link', '/download-ready', '/category/test', '/tag/test', '/author/test', '/feed']) {
      assert.equal((await request(route, 'GET', undefined, true)).status, 404, route);
    }
    assert.equal((await request('/api/commerce/products', 'GET', undefined, true)).status, 401);
    assert.equal((await request('/api/downloads/settings', 'GET', undefined, true)).status, 401);
    assert.equal((await request('/api/downloads/settings', 'POST', {}, true)).status, 401);
    assert.equal((await request('/downloads/private.txt', 'GET', undefined, true)).status, 403);
    const icon = await request('/favicon.ico', 'GET', undefined, true);
    assert.equal(icon.status, 200);
    assert.equal(icon.data.readUInt16LE(2), 1);
    assert.equal(icon.data.readUInt16LE(4), 3);
  });
  await pass('empty PostgreSQL and protected first-owner setup', async () => {
    assert.equal((await api('/api/auth/setup')).required, true);
    assert.equal((await api('/api/storefront/products')).total, 0);
    assert.equal((await api('/api/content/posts')).total, 0);
    assert.equal((await request('/api/auth/setup', 'POST', { setup_token: 'invalid' })).status, 403);
    assert.equal((await request('/api/auth/setup', 'POST', {}, false, { Origin: 'http://invalid.test' })).status, 403);
    const owner = await api('/api/auth/setup', 'POST', { setup_token: setupToken, username: 'testowner', email: billing.email, password });
    assert(owner.id > 0);
    assert.equal((await api('/api/auth/setup')).required, false);
    assert.equal((await request('/api/auth/setup', 'POST', { setup_token: setupToken, username: 'otherowner', email: 'other@example.test', password })).status, 409);
    assert.equal((await api('/api/content/health')).database.engine, 'PostgreSQL');
  });
  let post, category, menu;
  await pass('CMS posts, terms, menus, settings, comments and import/export', async () => {
    category = await api('/api/content/categories', 'POST', { name: 'Test category', slug: 'test-category' });
    await api(`/api/content/categories/${category.id}`, 'PATCH', { name: 'Updated category' });
    post = await api('/api/content/posts', 'POST', { title: 'Test post', status: 'draft', content: [{ id: 'paragraph', type: 'paragraph', attrs: { text: 'Real stored text' } }], category_ids: [category.id] });
    post = await api(`/api/content/posts/${post.id}`, 'PATCH', { title: 'Updated post', status: 'publish' });
    assert.equal((await api('/api/content/posts?search=Updated')).total, 1);
    const storedPost = (await testDb.query('SELECT p.slug,p.type,p.lang,p.status,l.active FROM posts p LEFT JOIN languages l ON l.slug=p.lang WHERE p.id=$1', [post.id])).rows[0];
    const defaultLanguage = (await testDb.query("SELECT value FROM options WHERE name='default_language'")).rows[0]?.value;
    assert.deepEqual(storedPost, { slug: post.slug, type: 'post', lang: defaultLanguage, status: 'publish', active: 1 }, JSON.stringify({ storedPost, defaultLanguage }));
    const singlePost = await request('/read/' + post.slug);
    assert.equal(singlePost.status, 200, `${post.slug}: ${singlePost.data.toString().slice(0, 500)}`);
    assert.equal((await request('/' + post.slug)).status, 404);
    const search = await api('/api/content/search?search=Updated');
    assert(search.items.some(item => item.url === '/read/' + post.slug));
    const feed = await request('/journal/feed');
    assert(feed.data.toString().includes(`${origin}/read/${post.slug}`));
    for (const route of ['/topics/test-category', '/creators/testowner']) assert.equal((await request(route)).status, 200, route);
    menu = await api('/api/content/menus', 'POST', { name: 'Test menu', location: 'primary' });
    await api(`/api/content/menus/${menu.id}`, 'PUT', { name: 'Updated menu', items: [{ label: 'Test post', url: '/read/' + post.slug, type: 'custom', sort_order: 0 }] });
    await api('/api/content/settings', 'POST', { site_title: 'Test workspace' });
    await api('/api/content/comments', 'POST', { post_id: post.id, author_name: 'Test comment', author_email: billing.email, content: 'Stored comment' });
    const exported = await api('/api/content/tools/export');
    assert(exported.posts.length > 0);
    const imported = await api('/api/content/tools/import', 'POST', { posts: [{ id: 123, title: 'Imported', slug: 'imported', type: 'page', status: 'draft', content: '[]' }], terms: [], comments: [] });
    assert.equal(imported.importedPosts, 1);
    await api(`/api/content/posts/${post.id}`, 'DELETE');
    await api(`/api/content/posts/${post.id}?action=restore`, 'DELETE');
  });
  await pass('public front-page visibility and published-only hreflang', async () => {
    const languages = await api('/api/content/languages');
    assert(languages.some(language => language.slug === 'en'));
    await api('/api/content/languages', 'POST', { name: 'Persian', slug: 'fa', locale: 'fa_IR', is_rtl: true, flag_code: 'ir' });
    const front = await api('/api/content/posts', 'POST', { title: 'Hidden front-page marker', type: 'page', status: 'draft', content: [{ id: 'front', type: 'paragraph', attrs: { text: 'Hidden front-page body marker' } }] });
    await api('/api/content/settings', 'POST', { show_on_front: 'page', page_on_front: front.id });
    const hiddenHome = await request('/', 'GET', undefined, true);
    assert.equal(hiddenHome.status, 200);
    assert(!hiddenHome.data.toString().includes('Hidden front-page marker'));
    assert(!hiddenHome.data.toString().includes('Hidden front-page body marker'));
    await api(`/api/content/posts/${front.id}`, 'PATCH', { status: 'publish' });
    const publishedHome = await request('/', 'GET', undefined, true);
    assert.equal(publishedHome.status, 200);
    assert(publishedHome.data.toString().includes('<h1>Hidden front-page marker</h1>'));
    assert(publishedHome.data.toString().includes('Hidden front-page body marker'));
    await api('/api/content/settings', 'POST', { show_on_front: 'posts', page_on_front: 0 });
    await api(`/api/content/posts/${post.id}`, 'PATCH', { status: 'publish' });
    const translation = await api('/api/content/posts', 'POST', { title: 'Hidden translation marker', type: 'post', status: 'draft', lang: 'fa', translation_id: post.id, content: [] });
    const article = await request('/read/' + post.slug, 'GET', undefined, true);
    assert.equal(article.status, 200);
    assert(!article.data.toString().includes('hreflang="fa"'));
    assert(!article.data.toString().includes(translation.slug));
    assert.equal((await request('/fa/read/' + translation.slug, 'GET', undefined, true)).status, 404);
  });
  await pass('translation authorization, language scopes and safe XLIFF/PO imports', async () => {
    const makeUser = async (username, role) => (await api('/api/content/users', 'POST', { username, email: `${username}@example.test`, password, role })).id;
    const contributorAId = await makeUser('translation-a', 'contributor');
    const contributorBId = await makeUser('translation-b', 'contributor');
    const editorId = await makeUser('translation-editor', 'editor');
    const contributorA = await loginClient('translation-a');
    const contributorB = await loginClient('translation-b');
    const editor = await loginClient('translation-editor');
    const source = await api('/api/content/posts', 'POST', { title: 'Authorization source', slug: 'authorization-source', status: 'draft', lang: 'en', author_id: contributorAId, content: [{ id: 'source', type: 'paragraph', attrs: { text: 'Source text' } }] });
    const foreignDraft = await api('/api/content/posts', 'POST', { title: 'Foreign draft', slug: 'foreign-draft', status: 'draft', lang: 'fa', translation_id: source.id, author_id: contributorBId, content: [] });
    assert.equal((await request(`/api/content/translations?post_id=${source.id}`, 'GET', undefined, true)).status, 401);
    const siblings = await contributorA.api(`/api/content/translations?post_id=${source.id}`);
    assert(siblings.some(s => s.id === source.id && s.author_id === contributorAId));
    assert.equal(siblings.some(s => s.id === foreignDraft.id), false);
    assert.equal((await contributorA.request(`/api/content/posts/${foreignDraft.id}`, 'PATCH', { title: 'Blocked draft edit' })).status, 403);
    await api(`/api/content/posts/${foreignDraft.id}`, 'PATCH', { status: 'private' });
    assert.equal((await contributorA.request(`/api/content/posts/${foreignDraft.id}`, 'PATCH', { title: 'Blocked private edit' })).status, 403);
    assert.equal((await contributorA.request('/api/content/translations', 'POST', { action: 'create', source_id: source.id, lang: 'fa' })).status, 403);
    assert.equal((await testDb.query('SELECT title,status FROM posts WHERE id=$1', [foreignDraft.id])).rows[0].title, 'Foreign draft');
    assert.equal((await testDb.query('SELECT status FROM posts WHERE id=$1', [foreignDraft.id])).rows[0].status, 'private');

    const publishSource = await api('/api/content/posts', 'POST', { title: 'Publish gate source', slug: 'publish-gate-source', status: 'draft', lang: 'en', author_id: contributorAId, content: [] });
    const publishDenied = await contributorA.request('/api/content/translations', 'POST', { action: 'create', source_id: publishSource.id, lang: 'fa', publish: true });
    assert.equal(publishDenied.status, 403);
    assert.equal(publishDenied.data.error, 'Forbidden');
    assert.equal((await testDb.query('SELECT count(*)::int c FROM posts WHERE translation_id=$1 AND lang=$2', [publishSource.id, 'fa'])).rows[0].c, 0);

    const faId = Number((await testDb.query('SELECT id FROM languages WHERE slug=$1', ['fa'])).rows[0].id);
    await api(`/api/content/languages/${faId}`, 'PATCH', { active: false });
    const inactive = await contributorA.request('/api/content/translations', 'POST', { action: 'create', source_id: publishSource.id, lang: 'fa' });
    assert.equal(inactive.status, 400);
    assert.equal(inactive.data.error, 'Unknown language');
    const importsBefore = Number((await testDb.query('SELECT count(*)::int c FROM translation_imports')).rows[0].c);
    const inactiveImport = await translationImport(editor, 'inactive.xlf', `<xliff version="1.2"><file><body><trans-unit resname="post_${publishSource.id}|post_title"><source>Source</source><target>Blocked</target></trans-unit></body></file></xliff>`);
    assert.equal(inactiveImport.status, 400);
    assert.equal(inactiveImport.data.error, 'Unknown target language');
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM translation_imports')).rows[0].c), importsBefore);
    await api(`/api/content/languages/${faId}`, 'PATCH', { active: true });

    await api(`/api/content/users/${contributorAId}/languages`, 'PATCH', { scope: [{ language_slug: 'en', can_translate: 1 }] });
    assert.equal((await contributorA.request('/api/content/translations', 'POST', { action: 'create', source_id: publishSource.id, lang: 'fa' })).status, 403);
    await api(`/api/content/users/${editorId}/languages`, 'PATCH', { scope: [{ language_slug: 'en', can_translate: 1 }] });
    const scopedImport = await translationImport(editor, 'scoped.xlf', `<xliff version="1.2"><file><body><trans-unit resname="post_${publishSource.id}|post_title"><source>Source</source><target>Blocked</target></trans-unit></body></file></xliff>`);
    assert.equal(scopedImport.status, 403);
    assert.equal(scopedImport.data.error, 'Forbidden');
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM translation_imports')).rows[0].c), importsBefore);
    await api(`/api/content/users/${editorId}/languages`, 'PATCH', { scope: [] });

    const importSource = await api('/api/content/posts', 'POST', { title: 'Import source', slug: 'import-source', status: 'draft', lang: 'en', author_id: contributorAId, content: [{ id: 'block', type: 'paragraph', attrs: { text: 'Source' } }] });
    const sourceContent = (await testDb.query('SELECT content FROM posts WHERE id=$1', [importSource.id])).rows[0].content;
    const unsafeRefs = [`post_${importSource.id}|block|0.attrs.__proto__.polluted`, `post_${importSource.id}|block|0.attrs.constructor.prototype.polluted`];
    const unsafeXliff = `<xliff version="1.2" srcLang="en" trgLang="fa"><file><body>${unsafeRefs.map(ref => `<trans-unit resname="${ref}"><source>Source</source><target>PWNED</target></trans-unit>`).join('')}</body></file></xliff>`;
    assert.equal((await translationImport(editor, 'unsafe.xlf', unsafeXliff)).status, 400);
    const mixedXliff = `<xliff version="1.2" srcLang="en" trgLang="fa"><file><body><trans-unit resname="post_${importSource.id}|post_title"><source>Import source</source><target>Imported title</target></trans-unit>${unsafeRefs.map(ref => `<trans-unit resname="${ref}"><source>Source</source><target>PWNED</target></trans-unit>`).join('')}</body></file></xliff>`;
    const imported = await translationImport(editor, 'mixed.xlf', mixedXliff);
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    assert.equal(imported.data.count, 1);
    assert.equal(imported.data.result.applied, 1);
    assert.equal(imported.data.sample.some(e => unsafeRefs.includes(e.ref)), false);
    const target = (await testDb.query('SELECT id,title,content FROM posts WHERE translation_id=$1 AND lang=$2', [importSource.id, 'fa'])).rows[0];
    assert(target);
    assert.equal(target.title, 'Imported title');
    assert.equal((await testDb.query('SELECT content FROM posts WHERE id=$1', [importSource.id])).rows[0].content, sourceContent);
    assert.equal(/PWNED|polluted|__proto__|constructor/.test(JSON.stringify(target.content)), false);

    const unsafePo = `msgctxt "${unsafeRefs[0]}"\nmsgid "Source"\nmsgstr "PWNED"\n\nmsgctxt "${unsafeRefs[1]}"\nmsgid "Source"\nmsgstr "PWNED"\n`;
    assert.equal((await translationImport(editor, 'unsafe.po', unsafePo)).status, 400);
    const mixedPo = `msgctxt "post_${importSource.id}|post_excerpt"\nmsgid "Source excerpt"\nmsgstr "Imported excerpt"\n\nmsgctxt "${unsafeRefs[0]}"\nmsgid "Source"\nmsgstr "PWNED"\n`;
    const poImport = await translationImport(editor, 'mixed.po', mixedPo);
    assert.equal(poImport.status, 200, JSON.stringify(poImport.data));
    assert.equal(poImport.data.count, 1);
    assert.equal(poImport.data.result.applied, 1);
    assert.equal((await testDb.query('SELECT excerpt FROM posts WHERE id=$1', [target.id])).rows[0].excerpt, 'Imported excerpt');
    const audits = (await testDb.query('SELECT entries FROM translation_imports ORDER BY id DESC LIMIT 2')).rows;
    assert.equal(audits.length, 2);
    assert(audits.every(row => JSON.parse(row.entries).length === 1 && !JSON.parse(row.entries).some(e => unsafeRefs.includes(e.ref))));
    assert.equal((await contributorB.request(`/api/content/posts/${target.id}`, 'PATCH', { title: 'Still blocked' })).status, 403);
  });
  await downloadSettings({ require_login: 0, capture_email_enable: 0, download_limits_active: 0, download_type_option: 0, included_products: [], included_categories: [], included_tags: [], include_purchased: 1 });
  await shopSettings({ enable_downloads: 1, calc_taxes: 0, payment_cod_enabled: 0 });
  const p = await product('test-download');
  await pass('native product updates, selection and concurrent token replay', async () => {
    assert.equal((await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 12 })).price, 12);
    assert.equal((await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 0 })).price, 0);
    const r = await download(p.id, { files: [0] });
    assert.equal(r.status, 200);
    assert.equal((await request(r.data.files[0].url.replace('f=0', 'f=1'))).status, 410);
    const results = await Promise.all([request(r.data.files[0].url), request(r.data.files[0].url)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 410]);
    const zipped = await download(p.id);
    await downloadSettings({ force_zip: 1 });
    const zip = await download(p.id);
    assert.equal((await request(zip.data.zip.url)).status, 200);
    await downloadSettings({ force_zip: 0 });
    const token = new URL(zipped.data.files[0].url, origin).searchParams.get('token');
    await testDb.query('UPDATE download_tokens SET expires_at=$1 WHERE token=$2', ['2000-01-01T00:00:00.000Z', token]);
    assert.equal((await request(zipped.data.files[0].url)).status, 410);
  });
  await pass('native redirect download page and selected-file URLs', async () => {
    await downloadSettings({ download_type_option: 2 });
    const r = await download(p.id, { files: [1] });
    assert.equal(r.status, 200);
    assert.equal(new URL(r.data.url, origin).pathname, '/files/ready');
    assert.equal((await request(r.data.url)).status, 200);
    const token = new URL(r.data.url, origin).searchParams.get('token');
    const detail = await api('/api/downloads/token?token=' + token);
    assert(detail.file_urls.every(url => url.startsWith('/api/downloads/file?')));
    await downloadSettings({ download_type_option: 0 });
  });
  await pass('concurrent download limits and disabled master gates', async () => {
    const limited = await product('test-limited');
    await downloadSettings({ download_limits_active: 1, indy_items: { [limited.id]: { limit_enable: true, limit_amount: 1, limit_freq: 'all' } } });
    const results = await Promise.all([download(limited.id), download(limited.id)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 403]);
    await downloadSettings({ download_limits_active: 0, indy_items: {}, require_login: 1 });
    assert.equal((await download(p.id, {}, true)).status, 403);
    await downloadSettings({ require_login: 0, capture_email_enable: 1, capture_email_users_enable: 1 });
    assert.equal((await download(p.id, { email: '' })).data.capture_required, true);
    assert.equal((await download(p.id, { email: 'invalid' })).status, 400);
    await downloadSettings({ capture_email_enable: 0 });
    await shopSettings({ enable_downloads: 0 });
    assert.equal((await download(p.id)).status, 400);
    await shopSettings({ enable_downloads: 1 });
  });
  await pass('unconfigured SMTP fails without a token or fabricated success', async () => {
    await downloadSettings({ download_type_option: 1 });
    const before = (await testDb.query('SELECT count(*)::int c FROM download_tokens')).rows[0].c;
    assert.equal((await download(p.id)).status, 503);
    assert.equal((await testDb.query('SELECT count(*)::int c FROM download_tokens')).rows[0].c, before);
    assert.equal((await testDb.query("SELECT status FROM email_log ORDER BY id DESC LIMIT 1")).rows[0].status, 'unconfigured');
    await downloadSettings({ download_type_option: 0 });
  });
  let order;
  await pass('cart, coupon SQL, unpaid checkout, atomic confirmation and manual refund', async () => {
    await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 12, manage_stock: 1, stock_quantity: 3 });
    const coupon = await api('/api/commerce/coupons', 'POST', { code: 'TEST10', discount_type: 'percent', amount: 10, enabled: true });
    await api(`/api/commerce/coupons/${coupon.id}`, 'PATCH', { ...coupon, amount: 10 });
    await api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 2 });
    assert.equal((await api('/api/storefront/cart/coupon', 'POST', { code: 'test10' })).totals.total, 21.6);
    assert.equal((await request('/api/storefront/checkout', 'POST', { billing, payment_method: 'cod' })).status, 400);
    assert.equal((await api('/api/storefront/cart')).count, 2);
    await shopSettings({ payment_cod_enabled: 1 });
    const results = await Promise.all([request('/api/storefront/checkout', 'POST', { billing, payment_method: 'cod' }), request('/api/storefront/checkout', 'POST', { billing, payment_method: 'cod' })]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 400].sort());
    const result = results.find(r => r.status === 201).data;
    order = result.order;
    assert.equal(order.status, 'on-hold');
    assert.equal(order.transaction_id, '');
    const reservedCoupon = (await testDb.query('SELECT coupon_id,coupon_usage_state FROM orders WHERE id=$1', [order.id])).rows[0];
    assert.equal(Number(reservedCoupon.coupon_id), coupon.id);
    assert.equal(reservedCoupon.coupon_usage_state, 'reserved');
    assert.equal(Number((await testDb.query('SELECT usage_count FROM coupons WHERE id=$1', [coupon.id])).rows[0].usage_count), 1);
    assert.equal((await request(`/api/storefront/orders/${order.id}`, 'GET', undefined, true)).status, 403);
    assert.equal((await request(`/api/storefront/orders/${order.id}?email=owner%40example.test`, 'GET', undefined, true)).status, 403);
    assert.equal((await request(`/api/storefront/orders/${order.id}?key=${order.access_token}`, 'GET', undefined, true)).status, 200);
    assert(result.email_warning.includes('Mail is not set up'));
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 3);
    await api(`/api/commerce/orders/${order.id}`, 'PATCH', { status: 'completed' });
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 1);
    assert.equal((await testDb.query('SELECT coupon_usage_state FROM orders WHERE id=$1', [order.id])).rows[0].coupon_usage_state, 'consumed');
    await api(`/api/commerce/orders/${order.id}/notes`, 'POST', { content: 'Payment manually confirmed' });
    const refundKey = `manual-${randomBytes(12).toString('hex')}`;
    const refunds = await Promise.all([
      request(`/api/commerce/orders/${order.id}/refunds`, 'POST', { amount: 21.6, reason: 'Manual test refund' }, false, { 'Idempotency-Key': refundKey }),
      request(`/api/commerce/orders/${order.id}/refunds`, 'POST', { amount: 21.6, reason: 'Manual test refund' }, false, { 'Idempotency-Key': refundKey }),
    ]);
    assert(refunds.every(r => r.status < 400), JSON.stringify(refunds.map(r => r.data)));
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM order_refunds WHERE order_id=$1', [order.id])).rows[0].c), 1);
    assert.equal((await api(`/api/commerce/orders/${order.id}`)).status, 'refunded');
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 3);
    assert.equal((await testDb.query('SELECT coupon_usage_state FROM orders WHERE id=$1', [order.id])).rows[0].coupon_usage_state, 'released');
    assert.equal(Number((await testDb.query('SELECT usage_count FROM coupons WHERE id=$1', [coupon.id])).rows[0].usage_count), 0);
    assert.equal((await api('/api/storefront/cart')).count, 0);
    assert.equal((await api('/api/commerce/reports')).series.length, 30);
    assert.equal((await api('/api/downloads/stats')).series.length, 30);
  });
  await pass('registration validation and unprivileged roles', async () => {
    await api('/api/content/settings', 'POST', { users_can_register: 1, default_role: 'administrator' });
    assert.equal((await request('/api/auth/register', 'POST', { username: 'short', email: 'short@example.test', password: 'short' }, true)).status, 400);
    const r = await request('/api/auth/register', 'POST', { username: 'registered', email: 'registered@example.test', password }, true);
    assert.equal(r.status, 201);
    assert.equal((await testDb.query('SELECT role FROM users WHERE id=$1', [r.data.id])).rows[0].role, 'subscriber');
  });
  await stop();
  await start();
  // The CMS ships its own mail engine; there is no SMTP relay to point at a
  // fake server. Configure a domain + system mailbox, deliver to a local
  // mailbox, and assert the message lands in that mailbox's INBOX.
  await pass('native mail delivery and retained selected file link', async () => {
    await api('/api/mail/system-sender', 'POST', { hostname: 'example.test' });
    const acct = await api('/api/mail/accounts', 'POST', { domain_id: (await api('/api/mail/domains')).data.domains.find(d => d.name === 'example.test').id, local_part: 'buyer', display_name: 'Buyer', secret: mailCredentials.password });
    assert(acct.data.account.id);
    await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 0 });
    await downloadSettings({ download_type_option: 1 });
    const r = await download(p.id, { files: [1], email: mailCredentials.address });
    assert.equal(r.status, 200);
    assert.equal(r.data.type, 'email');
    const row = (await testDb.query('SELECT status,message_id,body FROM email_log ORDER BY id DESC LIMIT 1')).rows[0];
    assert.equal(row.status, 'accepted'); assert(row.message_id);
    assert(row.body.includes(`${origin}/files/access?token=`));
    const token = row.body.match(/token=([a-f0-9]+)/)[1];
    assert.equal((await request('/files/access?token=' + token)).status, 200);
    assert.equal((await api('/api/downloads/token?token=' + token)).product.files.length, 1);
    // The message is now in the buyer's INBOX (local delivery is synchronous).
    const inbox = await testDb.query(
      `SELECT m.id FROM mail_messages m JOIN mail_folders f ON f.id=m.folder_id
       WHERE f.account_id=$1 AND f.name='INBOX'`, [acct.data.account.id]);
    assert(inbox.rows.length >= 1, 'message delivered to local INBOX');
    await downloadSettings({ download_type_option: 0 });
  });
  let alice, bob, paidOrder;
  await pass('guest cart identity, one-release cookie fallback and public coupon visibility', async () => {
    const guest = makeClient();
    await guest.api('/api/storefront/cart');
    assert.match(guest.jar.get('ry_cart') || '', /^[a-f0-9]{32}$/);
    assert.equal(guest.jar.has('wc_cart'), false);
    const legacy = makeClient(new Map([['wc_cart', 'legacy-cart-key']]));
    await legacy.api('/api/storefront/cart');
    assert.equal(legacy.jar.get('ry_cart'), 'legacy-cart-key');

    await api('/api/commerce/coupons', 'POST', { code: 'ROADMAP10', description: 'Roadmap integration coupon', discount_type: 'percent', amount: 10, enabled: true });
    await api('/api/commerce/coupons', 'POST', { code: 'EXPIRED', discount_type: 'fixed_cart', amount: 2, expiry_date: '2000-01-01', enabled: true });
    const exhausted = await api('/api/commerce/coupons', 'POST', { code: 'USEDUP', discount_type: 'fixed_cart', amount: 2, usage_limit: 1, enabled: true });
    await testDb.query('UPDATE coupons SET usage_count=1 WHERE id=$1', [exhausted.id]);
    await api('/api/commerce/coupons', 'POST', { code: 'DISABLED', discount_type: 'fixed_cart', amount: 2, enabled: false });
    await api('/api/commerce/coupons', 'POST', { code: 'PRODUCTONLY', discount_type: 'fixed_product', amount: 2, product_ids: [p.id], enabled: true });
    await api('/api/commerce/coupons', 'POST', { code: 'CATEGORYONLY', discount_type: 'fixed_cart', amount: 2, category_ids: [999], enabled: true });

    const ownerReferral = await api('/api/storefront/referral');
    alice = makeClient();
    const signup = await alice.request('/api/auth/register', 'POST', { username: 'roadmapalice', email: 'alice@example.test', password, ref: ownerReferral.code });
    assert.equal(signup.status, 201);
    assert.equal((await makeClient().request('/api/storefront/coupons', 'GET', undefined, true)).status, 401);
    const visible = await alice.api('/api/storefront/coupons');
    const codes = visible.coupons.map(c => c.code);
    assert(codes.includes('roadmap10'));
    for (const code of ['expired', 'usedup', 'disabled', 'productonly', 'categoryonly']) assert.equal(codes.includes(code), false, code);
    assert(visible.coupons.every(c => c.valid === true));
    assert(visible.coupons.every(c => !('product_ids' in c) && !('category_ids' in c) && !('usage_count' in c)));

    await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 12, manage_stock: 1, stock_quantity: 10 });
    await alice.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
    const cart = await alice.api('/api/storefront/cart/coupon', 'POST', { code: 'ROADMAP10' });
    assert.equal(cart.totals.discount_total, 1.2);
    assert.equal(cart.totals.total, 10.8);
    await alice.api('/api/storefront/cart/coupon', 'DELETE');
    const scopedCart = await alice.api('/api/storefront/cart/coupon', 'POST', { code: 'PRODUCTONLY' });
    assert.equal(scopedCart.totals.discount_total, 2);
    assert.equal(scopedCart.totals.total, 10);
    await alice.api('/api/storefront/cart/coupon', 'POST', { code: 'ROADMAP10' });
    assert.match(alice.jar.get('ry_cart') || '', /^[a-f0-9]{32}$/);
  });
  await pass('referral attribution, stable code, leaderboard and referrer notification', async () => {
    const ownerReferral = await api('/api/storefront/referral');
    assert.match(ownerReferral.code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    assert.equal((await api('/api/storefront/referral')).code, ownerReferral.code);
    bob = makeClient();
    assert.equal((await bob.request('/api/auth/register', 'POST', { username: 'roadmapbob', email: 'bob@example.test', password, ref: 'UNKNOWN' })).status, 201);
    await testDb.query(`CREATE OR REPLACE FUNCTION ry_test_fail_referral_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.kind='referral.signup' THEN RAISE EXCEPTION 'forced referral notification failure'; END IF; RETURN NEW; END; $$`);
    await testDb.query('DROP TRIGGER IF EXISTS ry_test_fail_referral_notification ON notifications');
    await testDb.query('CREATE TRIGGER ry_test_fail_referral_notification BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION ry_test_fail_referral_notification()');
    try {
      const charlie = makeClient();
      const registration = await charlie.request('/api/auth/register', 'POST', { username: 'roadmapcharlie', email: 'charlie@example.test', password, ref: ownerReferral.code });
      assert.equal(registration.status, 201, JSON.stringify(registration.data));
      const charlieId = Number((await testDb.query('SELECT id FROM users WHERE username=$1', ['roadmapcharlie'])).rows[0].id);
      assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM referral_attributions WHERE referred_user_id=$1', [charlieId])).rows[0].c), 1);
    } finally {
      await testDb.query('DROP TRIGGER IF EXISTS ry_test_fail_referral_notification ON notifications');
      await testDb.query('DROP FUNCTION IF EXISTS ry_test_fail_referral_notification()');
    }
    const aliceId = Number((await testDb.query('SELECT id FROM users WHERE username=$1', ['roadmapalice'])).rows[0].id);
    const rows = await testDb.query('SELECT referrer_user_id,referred_user_id FROM referral_attributions WHERE referred_user_id=$1', [aliceId]);
    assert.equal(rows.rows.length, 1);
    const ownerId = Number((await testDb.query('SELECT user_id FROM referral_codes WHERE code=$1', [ownerReferral.code])).rows[0].user_id);
    assert.equal(Number(rows.rows[0].referrer_user_id), ownerId);
    const attributed = Number((await testDb.query('SELECT count(*)::int c FROM referral_attributions WHERE referrer_user_id=$1', [ownerId])).rows[0].c);
    assert.equal((await api('/api/storefront/referral')).attributed_signups, attributed);
    const joined = '2020-01-02T03:04:05.000Z';
    await testDb.query('UPDATE users SET created_at=$1 WHERE id=$2', [joined, ownerId]);
    const firstAttribution = await testDb.query('SELECT created_at FROM referral_attributions WHERE referrer_user_id=$1 ORDER BY id LIMIT 1', [ownerId]);
    const admin = await api('/api/commerce/referrals');
    const leaderboardRow = admin.leaderboard.find(row => row.code === ownerReferral.code);
    assert(leaderboardRow && leaderboardRow.signups >= 1);
    assert.equal(leaderboardRow.joined, joined);
    assert.notEqual(leaderboardRow.joined, firstAttribution.rows[0].created_at);
    await waitFor(async () => (await api('/api/storefront/notifications')).notifications.some(n => n.kind === 'referral.signup'), 'Referrer notification was not emitted');
    const aliceSummary = await alice.api('/api/storefront/referral');
    assert.match(aliceSummary.url, /\/auth\/sign-in\?ref=/);
  });
  await pass(process.env.TEST_PRODUCTION === '1' ? 'production checkout keeps the mock gateway disabled' : 'mock payment verification, amount checks, callback replay and account receipt', async () => {
    if (process.env.TEST_PRODUCTION === '1') {
      await shopSettings({ currency: 'USD', payment_cod_enabled: 1, payment_mock_enabled: 0, payment_zarinpal_enabled: 0, payment_zarinpal_merchant_id: '' });
      const checkout = await alice.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'cod' });
      assert.equal(checkout.order.status, 'on-hold');
      assert.equal(checkout.order.total, 10.8);
      paidOrder = checkout.order;
      await alice.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
      const rejected = await alice.request('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'mock' });
      assert.equal(rejected.status, 400);
      assert.equal(rejected.data.message_key, 'Invalid payment method.');
      return;
    }
    await shopSettings({ currency: 'USD', payment_mock_enabled: 1, payment_zarinpal_enabled: 0, payment_zarinpal_merchant_id: '' });
    await api('/api/commerce/sms/settings', 'POST', {
      sms_gateway: 'logger', order_status: ['processing'], super_admin_order_status: [],
      product_admin_meta_order_status: [], sms_body_processing: 'Payment confirmed for order {order_number}.',
    });
    const checkout = await alice.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'mock' });
    assert.equal(checkout.order.status, 'on-hold');
    assert.equal(checkout.order.total, 10.8);
    paidOrder = checkout.order;
    const paidAliceId = Number((await testDb.query('SELECT id FROM users WHERE username=$1', ['roadmapalice'])).rows[0].id);
    const createdNotices = (await testDb.query('SELECT user_id FROM notifications WHERE dedupe_key=$1', [`order:${paidOrder.id}:created`])).rows;
    assert(createdNotices.length >= 2);
    assert(createdNotices.every(row => Number(row.user_id) > 0));
    assert(createdNotices.some(row => Number(row.user_id) === paidAliceId));
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 10);
    const paymentKey = `start-${randomBytes(12).toString('hex')}`;
    const firstStart = await alice.request('/api/storefront/payments/start', 'POST', { order_id: paidOrder.id }, false, { 'Idempotency-Key': paymentKey });
    assert.equal(firstStart.status, 200, JSON.stringify(firstStart.data));
    const started = firstStart.data;
    const replayed = await alice.request('/api/storefront/payments/start', 'POST', { order_id: paidOrder.id }, false, { 'Idempotency-Key': paymentKey });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.data.attemptId, started.attemptId);
    assert.equal(replayed.data.redirectUrl, started.redirectUrl);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE order_id=$1 AND idempotency_key=$2', [paidOrder.id, paymentKey])).rows[0].c), 1);
    assert.equal((await alice.request('/api/storefront/payments/start', 'POST', { order_id: paidOrder.id }, false, { 'Idempotency-Key': 'short' })).status, 400);
    const authority = new URL(started.redirectUrl, origin).searchParams.get('authority');
    assert(authority.startsWith('mock_'));
    const attempt = (await testDb.query('SELECT * FROM payment_attempts WHERE id=$1', [started.attemptId])).rows[0];
    assert.deepEqual(Object.keys(JSON.parse(attempt.request_payload)).sort(), ['amount', 'currency', 'description', 'order_id']);
    const staleStart = await alice.api('/api/storefront/payments/start', 'POST', { order_id: paidOrder.id });
    const staleAuthority = new URL(staleStart.redirectUrl, origin).searchParams.get('authority');
    const callback = async (status = 'OK', targetAuthority = authority) => {
      const r = await fetch(`${origin}/api/storefront/payments/callback?Authority=${encodeURIComponent(targetAuthority)}&Status=${status}`, { redirect: 'manual' });
      assert.equal(r.status, 302);
      return new URL(r.headers.get('location'), origin);
    };
    const concurrentCallbacks = await Promise.all([callback(), callback()]);
    assert(concurrentCallbacks.every(r => r.pathname === `/purchase/receipt/${paidOrder.id}` && ['ok', 'verifying'].includes(r.searchParams.get('payment'))));
    assert(concurrentCallbacks.some(r => r.searchParams.get('payment') === 'ok'));
    const receipt = await callback();
    assert.equal(receipt.pathname, `/purchase/receipt/${paidOrder.id}`);
    assert.equal(receipt.searchParams.get('payment'), 'ok');
    assert.equal(receipt.searchParams.get('key'), paidOrder.access_token);
    assert.equal((await callback()).searchParams.get('payment'), 'ok');
    await testDb.query("UPDATE notifications SET created_at='2000-01-01T00:00:00.000Z' WHERE dedupe_key=$1", [`payment:${paidOrder.id}:${authority}`]);
    assert.equal((await callback()).searchParams.get('payment'), 'ok');
    const deliveries = (await testDb.query("SELECT channel,status,attempts FROM order_event_deliveries WHERE order_id=$1 AND event='payment.confirmed' ORDER BY channel", [paidOrder.id])).rows;
    assert.deepEqual(deliveries.map(row => row.channel), ['email', 'notification', 'sms']);
    assert(deliveries.every(row => row.status === 'sent' && Number(row.attempts) === 1));
    assert.equal(Number((await testDb.query("SELECT count(*)::int c FROM email_log WHERE type='payment-confirmation' AND subject=$1", [`Payment confirmed for order #${paidOrder.number}`])).rows[0].c), 1);
    assert.equal(Number((await testDb.query("SELECT count(*)::int c FROM sms_archive WHERE post_id=$1 AND post_type='order' AND type=2 AND message LIKE 'Payment confirmed for order %'", [paidOrder.id])).rows[0].c), 1);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM notifications WHERE dedupe_key=$1', [`payment:${paidOrder.id}:${authority}`])).rows[0].c), 1);
    assert.equal((await callback('OK', staleAuthority)).searchParams.get('payment'), 'failed');
    assert.equal((await testDb.query('SELECT status,error FROM payment_attempts WHERE authority=$1', [staleAuthority])).rows[0].status, 'failed');
    assert.equal((await api(`/api/commerce/orders/${paidOrder.id}`)).status, 'processing');
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 9);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM order_notes WHERE order_id=$1 AND author=\'payment\'', [paidOrder.id])).rows[0].c), 1);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE authority=$1 AND status=$2', [authority, 'paid'])).rows[0].c), 1);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM notifications WHERE dedupe_key=$1', [`payment:${paidOrder.id}:${authority}`])).rows[0].c), 1);
    assert.equal((await request(`/purchase/receipt/${paidOrder.id}?key=${paidOrder.access_token}`)).status, 200);
    await api(`/api/commerce/orders/${paidOrder.id}/notes`, 'POST', { content: 'Internal staff-only note', is_customer_note: false });
    await api(`/api/commerce/orders/${paidOrder.id}/notes`, 'POST', { content: 'Customer-visible note', is_customer_note: true });
    const ownerOrder = await alice.api(`/api/storefront/orders/${paidOrder.id}`);
    assert.deepEqual(ownerOrder.notes.map(n => n.content), ['Customer-visible note']);
    assert.equal((await bob.request(`/api/storefront/orders/${paidOrder.id}`)).status, 403);
    const adminOrder = await api(`/api/commerce/orders/${paidOrder.id}`);
    assert(adminOrder.notes.some(n => n.content === 'Internal staff-only note'));
    const account = await alice.api('/api/storefront/account');
    assert(account.orders.some(order => order.id === paidOrder.id && order.status === 'processing'));
    assert(account.orders.find(order => order.id === paidOrder.id).notes.every(n => n.is_customer_note === 1));
    const bobFeed = await bob.api('/api/storefront/notifications');
    assert.equal(bobFeed.notifications.some(n => n.kind === 'order.paid' && n.url.includes(String(paidOrder.id))), false);
    const paidNotice = (await testDb.query('SELECT url,body FROM notifications WHERE dedupe_key=$1', [`payment:${paidOrder.id}:${authority}`])).rows[0];
    assert.equal(JSON.stringify(paidNotice).includes(paidOrder.access_token), false);

    const partialKey = `partial-${randomBytes(12).toString('hex')}`;
    const partialRefund = await request(`/api/commerce/orders/${paidOrder.id}/refunds`, 'POST', { amount: 1, reason: 'Partial test refund' }, false, { 'Idempotency-Key': partialKey });
    assert.equal(partialRefund.status, 201);
    const partialReplay = await request(`/api/commerce/orders/${paidOrder.id}/refunds`, 'POST', { amount: 1, reason: 'Partial test refund' }, false, { 'Idempotency-Key': partialKey });
    assert.equal(partialReplay.status, 201);
    assert.equal((await api(`/api/commerce/orders/${paidOrder.id}`)).status, 'processing');
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 9);
    assert.equal((await testDb.query('SELECT coupon_usage_state FROM orders WHERE id=$1', [paidOrder.id])).rows[0].coupon_usage_state, 'consumed');
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM order_refunds WHERE order_id=$1', [paidOrder.id])).rows[0].c), 1);

    const guest = makeClient();
    await guest.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
    const guestCheckout = await guest.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'guest-payment@example.test', phone: '09123333333' }, payment_method: 'mock' });
    assert.equal(guestCheckout.order.customer_id, 0);
    const guestOrderId = guestCheckout.order.id;
    const attemptsBefore = Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE order_id=$1', [guestOrderId])).rows[0].c);
    assert.equal((await guest.request('/api/storefront/payments/start', 'POST', { order_id: guestOrderId })).status, 403);
    assert.equal((await guest.request('/api/storefront/payments/start', 'POST', { order_id: guestOrderId, access_token: 'wrong-token' })).status, 403);
    assert.equal((await bob.request('/api/storefront/payments/start', 'POST', { order_id: guestOrderId })).status, 403);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE order_id=$1', [guestOrderId])).rows[0].c), attemptsBefore);
    const guestKey = `guest-${randomBytes(12).toString('hex')}`;
    const guestStarts = await Promise.all([
      guest.request('/api/storefront/payments/start', 'POST', { order_id: guestOrderId, access_token: guestCheckout.order.access_token }, false, { 'Idempotency-Key': guestKey }),
      guest.request('/api/storefront/payments/start', 'POST', { order_id: guestOrderId, access_token: guestCheckout.order.access_token }, false, { 'Idempotency-Key': guestKey }),
    ]);
    assert(guestStarts.every(r => [200, 409].includes(r.status)), JSON.stringify(guestStarts.map(r => r.data)));
    const successfulGuestStarts = guestStarts.filter(r => r.status === 200);
    assert(successfulGuestStarts.length >= 1);
    assert(successfulGuestStarts.every(r => r.data.attemptId === successfulGuestStarts[0].data.attemptId && r.data.redirectUrl === successfulGuestStarts[0].data.redirectUrl));
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE order_id=$1 AND idempotency_key=$2', [guestOrderId, guestKey])).rows[0].c), 1);
    const guestStart = successfulGuestStarts[0].data;
    const guestAuthority = new URL(guestStart.redirectUrl, origin).searchParams.get('authority');
    assert.match(guestAuthority, /^mock_/);
    const guestCallback = await fetch(`${origin}/api/storefront/payments/callback?Authority=${encodeURIComponent(guestAuthority)}&Status=OK`, { redirect: 'manual' });
    assert.equal(new URL(guestCallback.headers.get('location'), origin).searchParams.get('payment'), 'ok');
    assert.equal((await api(`/api/commerce/orders/${guestOrderId}`)).status, 'processing');
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 8);
    const guestDeliveries = (await testDb.query("SELECT channel,status FROM order_event_deliveries WHERE order_id=$1 AND event='payment.confirmed' ORDER BY channel", [guestOrderId])).rows;
    assert.deepEqual(guestDeliveries.map(row => [row.channel, row.status]), [['email', 'sent'], ['sms', 'sent']]);
    const guestCreatedNotices = (await testDb.query('SELECT user_id FROM notifications WHERE dedupe_key=$1', [`order:${guestOrderId}:created`])).rows;
    assert(guestCreatedNotices.length >= 1 && guestCreatedNotices.every(row => Number(row.user_id) > 0));
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM notifications WHERE user_id IS NULL AND kind=$1', ['order.paid'])).rows[0].c), 0);
    assert.equal((await testDb.query('SELECT url,body FROM notifications WHERE dedupe_key=$1', [`payment:${guestOrderId}:${guestAuthority}`])).rowCount, 0);
    await api(`/api/commerce/orders/${guestOrderId}`, 'PATCH', { status: 'completed' });
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM notifications WHERE user_id IS NULL AND kind=$1', ['order'])).rows[0].c), 0);

    const roadmapCouponId = Number((await testDb.query('SELECT id FROM coupons WHERE lower(code)=lower($1)', ['ROADMAP10'])).rows[0].id);
    await alice.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
    await alice.api('/api/storefront/cart/coupon', 'POST', { code: 'ROADMAP10' });
    const cancelled = await alice.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'mock' });
    assert.equal(Number((await testDb.query('SELECT coupon_id FROM orders WHERE id=$1', [cancelled.order.id])).rows[0].coupon_id), roadmapCouponId);
    const cancelledStart = await alice.api('/api/storefront/payments/start', 'POST', { order_id: cancelled.order.id });
    const cancelledAuthority = new URL(cancelledStart.redirectUrl, origin).searchParams.get('authority');
    const cancelledCallback = await fetch(`${origin}/api/storefront/payments/callback?Authority=${encodeURIComponent(cancelledAuthority)}&Status=NOK`, { redirect: 'manual' });
    assert.equal(new URL(cancelledCallback.headers.get('location'), origin).searchParams.get('payment'), 'cancelled');
    assert.equal((await api(`/api/commerce/orders/${cancelled.order.id}`)).status, 'on-hold');
    const limitedStarts = await Promise.all(Array.from({ length: 6 }, () => alice.request('/api/storefront/payments/start', 'POST', { order_id: cancelled.order.id })));
    assert.equal(limitedStarts.filter(r => r.status === 200).length, 4, JSON.stringify(limitedStarts.map(r => r.data)));
    assert.equal(limitedStarts.filter(r => r.status === 429).length, 2, JSON.stringify(limitedStarts.map(r => r.data)));
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 8);
    const usageBeforeCancel = Number((await testDb.query('SELECT usage_count FROM coupons WHERE id=$1', [roadmapCouponId])).rows[0].usage_count);
    await api(`/api/commerce/orders/${cancelled.order.id}`, 'PATCH', { status: 'cancelled' });
    assert.equal((await testDb.query('SELECT coupon_usage_state FROM orders WHERE id=$1', [cancelled.order.id])).rows[0].coupon_usage_state, 'released');
    assert.equal(Number((await testDb.query('SELECT usage_count FROM coupons WHERE id=$1', [roadmapCouponId])).rows[0].usage_count), usageBeforeCancel - 1);
    assert.equal((await api(`/api/commerce/products/${p.id}`)).stock_quantity, 8);

    await alice.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
    const mismatch = await alice.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'mock' });
    const mismatchStart = await alice.api('/api/storefront/payments/start', 'POST', { order_id: mismatch.order.id });
    const mismatchAuthority = new URL(mismatchStart.redirectUrl, origin).searchParams.get('authority');
    await testDb.query('UPDATE payment_attempts SET amount=amount+1 WHERE id=$1', [mismatchStart.attemptId]);
    const mismatchCallback = await fetch(`${origin}/api/storefront/payments/callback?Authority=${encodeURIComponent(mismatchAuthority)}&Status=OK`, { redirect: 'manual' });
    assert.equal(new URL(mismatchCallback.headers.get('location'), origin).searchParams.get('payment'), 'failed');
    assert.equal((await api(`/api/commerce/orders/${mismatch.order.id}`)).status, 'on-hold');
    assert.equal((await testDb.query('SELECT error FROM payment_attempts WHERE id=$1', [mismatchStart.attemptId])).rows[0].error, 'Payment amount mismatch.');

    await shopSettings({ currency: 'EUR', payment_zarinpal_enabled: 1, payment_zarinpal_merchant_id: 'test-merchant-id' });
    await alice.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
    const zarinpal = await alice.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'zarinpal' });
    const rejected = await alice.request('/api/storefront/payments/start', 'POST', { order_id: zarinpal.order.id });
    assert.equal(rejected.status, 502);
    assert.match(rejected.data.error, /require IRR/);
    const rejectedAttempt = (await testDb.query('SELECT request_payload FROM payment_attempts WHERE order_id=$1 ORDER BY id DESC LIMIT 1', [zarinpal.order.id])).rows[0];
    assert.equal(JSON.stringify(JSON.parse(rejectedAttempt.request_payload)).includes('test-merchant-id'), false);
    assert.equal((await api(`/api/commerce/orders/${zarinpal.order.id}`)).status, 'on-hold');
    await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 10.55 });
    await shopSettings({ currency: 'IRR' });
    await alice.api('/api/storefront/cart', 'POST', { product_id: p.id, quantity: 1 });
    const fractional = await alice.api('/api/storefront/checkout', 'POST', { billing: { ...billing, email: 'alice@example.test', phone: '09121111111' }, payment_method: 'zarinpal' });
    const attemptsBeforeFractional = Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE order_id=$1', [fractional.order.id])).rows[0].c);
    const fractionalStart = await alice.request('/api/storefront/payments/start', 'POST', { order_id: fractional.order.id });
    assert.equal(fractionalStart.status, 422);
    assert.match(fractionalStart.data.error, /whole-number IRR/);
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM payment_attempts WHERE order_id=$1', [fractional.order.id])).rows[0].c), attemptsBeforeFractional);
    await shopSettings({ currency: 'USD', payment_zarinpal_enabled: 0, payment_zarinpal_merchant_id: '', payment_mock_enabled: 0 });
  });
  await pass('ticket ownership, support thread, notifications and mobile feed parity', async () => {
    const bobId = Number((await testDb.query('SELECT id FROM users WHERE username=$1', ['roadmapbob'])).rows[0].id);
    const ownerId = Number((await testDb.query('SELECT id FROM users WHERE username=$1', ['testowner'])).rows[0].id);
    const ticket = await alice.api('/api/storefront/tickets', 'POST', { subject: 'Roadmap paid order support', body: 'Please help with my paid order.', order_id: String(paidOrder.number), priority: 'high' });
    assert.equal(ticket.status, 'open');
    assert.equal(ticket.order_id, paidOrder.id);
    assert.equal((await bob.request('/api/storefront/tickets', 'POST', { subject: 'Foreign order ticket', body: 'This order does not belong to me.', order_id: String(paidOrder.number) })).status, 404);
    assert.equal((await alice.request('/api/storefront/tickets', 'POST', { subject: 'Missing order ticket', body: 'This order does not exist.', order_id: 'missing-order-number' })).status, 404);
    assert.equal((await bob.request(`/api/storefront/tickets/${ticket.id}`)).status, 403);
    assert.equal((await bob.request(`/api/storefront/tickets/${ticket.id}/reply`, 'POST', { body: 'Not my ticket' })).status, 403);
    const inbox = await api(`/api/commerce/tickets?search=${encodeURIComponent('Roadmap paid order support')}`);
    assert(inbox.items.some(item => item.id === ticket.id));
    assert.equal(inbox.items.find(item => item.id === ticket.id).unread, 1);
    assert(inbox.unread_count >= 1);
    assert(inbox.staff.some(item => item.id === ownerId));
    assert.equal((await api(`/api/commerce/tickets/${ticket.id}`)).unread, 0);
    assert.equal((await api(`/api/commerce/tickets?search=${encodeURIComponent('Roadmap paid order support')}`)).items.find(item => item.id === ticket.id).unread, 0);
    assert.equal((await request(`/api/commerce/tickets/${ticket.id}`, 'PATCH', { assigned_to: bobId })).status, 400);
    assert.equal((await api(`/api/commerce/tickets/${ticket.id}`, 'PATCH', { assigned_to: ownerId })).assigned_to, ownerId);
    assert.equal((await alice.api('/api/storefront/tickets')).items.find(item => item.id === ticket.id).unread, 0);
    assert.equal((await alice.api(`/api/storefront/tickets/${ticket.id}/reply`, 'POST', { body: 'Customer follow-up' })).status, 'open');
    assert.equal((await api(`/api/commerce/tickets?search=${encodeURIComponent('Roadmap paid order support')}`)).items.find(item => item.id === ticket.id).unread, 1);
    await waitFor(async () => (await api('/api/storefront/notifications')).notifications.some(n => n.kind === 'ticket.customer_reply'), 'Staff ticket notification was not emitted');
    assert.equal(Number((await testDb.query('SELECT count(*)::int c FROM notifications WHERE user_id IS NULL AND kind=$1', ['ticket.customer_reply'])).rows[0].c), 0);
    assert.equal((await bob.api('/api/storefront/notifications')).notifications.some(n => n.kind === 'ticket.customer_reply'), false);
    assert.equal((await api(`/api/commerce/tickets/${ticket.id}/reply`, 'POST', { body: 'Support follow-up' })).status, 'pending');
    assert.equal((await api(`/api/commerce/tickets?search=${encodeURIComponent('Roadmap paid order support')}`)).items.find(item => item.id === ticket.id).unread, 0);
    assert.equal((await alice.api('/api/storefront/tickets')).items.find(item => item.id === ticket.id).unread, 1);
    assert.equal((await alice.api(`/api/storefront/tickets/${ticket.id}`)).unread, 0);
    assert.equal((await alice.api('/api/storefront/tickets')).items.find(item => item.id === ticket.id).unread, 0);
    const ticketNotice = await waitFor(async () => (await alice.api('/api/storefront/notifications')).notifications.find(n => n.kind === 'ticket.reply'), 'Ticket reply notification was not emitted');
    const ticketUrl = new URL(ticketNotice.url, origin);
    assert.equal(ticketUrl.pathname, '/account');
    assert.equal(ticketUrl.searchParams.get('ticket'), String(ticket.id));
    assert.equal((await alice.request(ticketNotice.url)).status, 200);
    const closed = await alice.api(`/api/storefront/tickets/${ticket.id}/close`, 'POST', {});
    assert.equal(closed.status, 'closed');
    assert.equal((await alice.request(`/api/storefront/tickets/${ticket.id}/reply`, 'POST', { body: 'Closed ticket reply' })).status, 400);

    const targeted = await api('/api/commerce/notifications', 'POST', { user_id: bobId, kind: 'announcement', title: 'Bob only', body: 'Targeted roadmap notification', url: '/account', level: 'info' });
    const broadcast = await api('/api/commerce/notifications', 'POST', { kind: 'announcement', title: 'Roadmap broadcast', body: 'Visible to every customer', url: '/account', level: 'info' });
    const bobStorefront = await bob.api('/api/storefront/notifications');
    const aliceStorefront = await alice.api('/api/storefront/notifications');
    assert(bobStorefront.notifications.some(n => n.id === targeted.id));
    assert(bobStorefront.notifications.some(n => n.id === broadcast.id));
    assert.equal(aliceStorefront.notifications.some(n => n.id === targeted.id), false);
    assert(aliceStorefront.notifications.some(n => n.id === broadcast.id));

    const bootstrap = await alice.api('/api/mobile/bootstrap');
    assert.equal(bootstrap.user.username, 'roadmapalice');
    assert.equal(bootstrap.capabilities.publish, false);
    const mobile = await alice.api('/api/mobile/notifications?device_id=roadmap-device');
    assert.deepEqual(mobile.notifications.map(n => n.id), aliceStorefront.notifications.map(n => n.id));
    assert.equal(mobile.unread, aliceStorefront.unread);
    const since = Math.max(...mobile.notifications.map(n => n.id));
    assert.deepEqual((await alice.api(`/api/mobile/notifications?since=${since}`)).notifications, []);
    await bob.api('/api/storefront/notifications', 'POST', { ids: [targeted.id] });
    const bobMobile = await bob.api('/api/mobile/notifications');
    assert(bobMobile.notifications.find(n => n.id === targeted.id).read_at);
    assert.equal((await alice.api('/api/storefront/notifications')).notifications.some(n => n.id === targeted.id), false);
  });
  await pass('public contact validation, rate limit and studio inbox mutations', async () => {
    const before = Number((await api('/api/commerce/contact-messages')).total);
    const guest = makeClient();
    const payload = { name: 'Roadmap Visitor', email: 'visitor@example.test', subject: 'Roadmap contact', message: 'This is a valid roadmap contact message.' };
    assert.equal((await guest.request('/api/public/contact', 'POST', { ...payload, email: 'invalid' })).status, 422);
    assert.equal((await guest.request('/api/public/contact', 'POST', { ...payload, website: 'spam.test' })).status, 200);
    assert.equal((await api('/api/commerce/contact-messages')).total, before);
    const submitted = [];
    for (let i = 0; i < 5; i++) {
      const r = await guest.request('/api/public/contact', 'POST', { ...payload, subject: `Roadmap contact ${i}` });
      assert.equal(r.status, 202);
      submitted.push(r.data.id);
    }
    assert.equal((await guest.request('/api/public/contact', 'POST', payload)).status, 429);
    const inbox = await api('/api/commerce/contact-messages?status=unhandled');
    assert.equal(inbox.total, before + 5);
    assert.equal((await api('/api/commerce/contact-messages', 'PATCH', { id: submitted[0], handled: true })).handled, 1);
    assert((await api('/api/commerce/contact-messages?status=handled')).items.some(item => item.id === submitted[0]));
    assert.equal((await api(`/api/commerce/contact-messages?id=${submitted[0]}`, 'DELETE')).deleted, 1);
    assert.equal((await api('/api/commerce/contact-messages')).total, before + 4);

    const burstClient = makeClient();
    const burstPayload = { name: 'Concurrent Visitor', email: 'burst@example.test', subject: 'Concurrent contact', message: 'This is a concurrent rate-limit verification message.' };
    assert.equal((await burstClient.request('/api/public/contact', 'POST', burstPayload)).status, 202);
    const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => burstClient.request('/api/public/contact', 'POST', { ...burstPayload, subject: `Concurrent contact ${i}` })));
    assert.equal(burst.filter(r => r.status === 202).length, 4);
    assert.equal(burst.filter(r => r.status === 429).length, 6);
    const acceptedIds = burst.filter(r => r.status === 202).map(r => r.data.id);
    assert.equal(new Set(acceptedIds).size, 4);
    assert.equal(Number((await testDb.query("SELECT count(*)::int c FROM contact_messages WHERE email='burst@example.test'")).rows[0].c), 5);
    assert.equal((await burstClient.request('/api/public/contact', 'POST', burstPayload)).status, 429);
  });
  if (process.env.BROWSER_TEST === '1') {
    await api(`/api/commerce/products/${p.id}`, 'PATCH', { regular_price: 12 });
    const browserTicket = (await api('/api/commerce/tickets?search=Roadmap%20paid%20order%20support')).items.find(item => item.subject === 'Roadmap paid order support');
    assert(browserTicket);
    await api(`/api/commerce/tickets/${browserTicket.id}`, 'PATCH', { status: 'open' });
    await api(`/api/commerce/tickets/${browserTicket.id}/reply`, 'POST', { body: 'Support reply prepared for browser verification.' });
    const { runBrowserSmoke } = await import('./browser-smoke.mjs');
    await runBrowserSmoke({ origin, username: 'testowner', password, productId: p.id, slug: p.slug, orderId: order.id, customerUsername: 'roadmapalice', customerTicketId: browserTicket.id, mailCredentials });
  }
  console.log('All isolated PostgreSQL checks passed. Main database was not modified.');
} finally {
  await stop();
  await testDb.end();
  await control.query(`DROP DATABASE "${dbName}"`);
  await control.end();
  for (const file of files) fs.unlinkSync(file);
}
