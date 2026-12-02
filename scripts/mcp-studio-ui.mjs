/**
 * Live UI verification of the Studio Automation & MCP page: real login, real
 * clicks, token issuance through the form, audit log and agent snippets.
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:3000';
const SHOT = 'C:/Users/archi/AppData/Local/Temp';
const results = [];
const rec = (step, ok, detail) => { results.push({ step, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${step} :: ${detail}`); };
const snap = async n => { const p = `${SHOT}/mcpui-${n}.png`; await page.screenshot({ path: p }); return p; };
const text = () => page.evaluate(() => document.body.innerText);
async function waitFor(fn, timeout = 20000, interval = 300) {
    const start = Date.now();
    while (Date.now() - start < timeout) { try { if (await fn()) return true; } catch {} await page.waitForTimeout(interval); }
    return false;
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx = browser.contexts()[0];
const page = ctx.pages().find(p => p.url().includes('localhost:3000')) || ctx.pages()[0];
page.setDefaultTimeout(25000);
page.setViewportSize({ width: 1440, height: 900 });
page.on('dialog', d => d.accept().catch(() => {}));

try {
    if (!process.env.RAYOMAND_TEST_PASSWORD) throw new Error("Set RAYOMAND_TEST_PASSWORD to run this Studio UI check.");
    // ---- real login (skipped when the browser already holds a session) ----
    await page.goto(`${BASE}/studio`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    if (!page.url().includes('/studio') || page.url().includes('sign-in')) {
        await page.goto(`${BASE}/auth/sign-in`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2000);
        if (await page.locator('#ry-identifier').count()) {
            await page.fill('#ry-identifier', process.env.RAYOMAND_TEST_USER || 'archi');
            await page.getByRole('button', { name: 'Continue', exact: true }).click();
            await page.waitForTimeout(2000);
            await page.waitForSelector('#ry-password', { timeout: 20000 });
            await page.fill('#ry-password', process.env.RAYOMAND_TEST_PASSWORD || "");
            await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        }
        await waitFor(async () => page.url().includes('/studio'), 20000);
    }
    rec('mcp/login', page.url().includes('/studio'), `url=${page.url()}`);

    // ---- nav entry ----
    const navLink = page.getByRole('link', { name: /Automation & MCP/i }).first();
    rec('mcp/nav-entry', await navLink.count() > 0, `present=${(await navLink.count()) > 0}`);

    // ---- open the page ----
    await page.goto(`${BASE}/studio/mcp`, { waitUntil: 'domcontentloaded' });
    const loaded = await waitFor(async () => (await text()).includes('Automation & MCP'), 20000);
    rec('mcp/page-loads', loaded, `url=${page.url()}`);
    await snap('01-page');

    const bodyText = await text();
    for (const label of ['Agent tokens', 'Activity log', 'Connect an agent', 'Issue a token']) {
        rec(`mcp/tab-${label}`, bodyText.includes(label), `visible=${bodyText.includes(label)}`);
    }

    // ---- create a token through the form ----
    const tokenName = `UI Agent ${Date.now()}`;
    await page.getByLabel('Token name').fill(tokenName);
    const contentRead = page.locator('input[type="checkbox"]').first();
    await contentRead.check();
    const systemRead = page.locator('input[type="checkbox"]').nth(1);
    await systemRead.check();
    await page.getByRole('button', { name: /Create token/i }).first().click();
    const issued = await waitFor(async () => (await text()).includes('rma_'), 20000);
    const issuedText = await text();
    const shownOnce = /shown only once|only once/i.test(issuedText);
    rec('mcp/token-issued-inline', issued, `rma_ shown=${issued} once-warning=${shownOnce}`);
    await snap('02-token-issued');

    // ---- the new row appears in the token table ----
    const rowVisible = await waitFor(async () => (await text()).includes(tokenName), 15000);
    rec('mcp/token-row-listed', rowVisible, `row=${rowVisible}`);
    const hasActive = (await text()).includes('Active');
    rec('mcp/token-state-active', hasActive, `active=${hasActive}`);

    // ---- revoke it through the UI ----
    await page.locator('tr', { hasText: tokenName }).getByRole('button', { name: /Revoke/i }).first().click();
    const revoked = await waitFor(async () => (await text()).includes('Revoked'), 15000);
    rec('mcp/token-revoked', revoked, `revoked=${revoked}`);
    await snap('03-token-revoked');

    // ---- audit tab ----
    await page.getByRole('tab', { name: /Activity log/i }).first().click();
    await page.waitForTimeout(2000);
    const auditText = await text();
    rec('mcp/audit-tab', /Automation activity|MCP Live Post|content\.posts|system\.whoami/.test(auditText), `len=${auditText.length}`);
    await snap('04-audit');

    // ---- connect tab ----
    await page.getByRole('tab', { name: /Connect an agent/i }).first().click();
    await page.waitForTimeout(1200);
    const connectText = await text();
    const hasStdio = connectText.includes('mcpServers') && connectText.includes('rayomand-cms');
    const hasHttp = connectText.includes('Streamable HTTP');
    rec('mcp/connect-snippets', hasStdio && hasHttp, `stdio=${hasStdio} http=${hasHttp}`);
    await snap('05-connect');

    // ---- final: open the public site to confirm nothing regressed ----
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    rec('mcp/site-still-ok', (await text()).length > 100, `url=${page.url()}`);
    await snap('06-site');
} catch (e) {
    rec('mcp/ui-exception', false, String(e && e.message ? e.message : e).slice(0, 300));
    await snap('99-exception').catch(() => {});
}
console.log('\nSUMMARY ' + results.filter(r => r.ok).length + '/' + results.length);
process.exit(0);