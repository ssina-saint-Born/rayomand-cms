/**
 * Live MCP verification: create a scoped token through the CMS API, drive the
 * built MCP server over stdio with a real MCP client, run a create/read/dry-run
 * /confirm scenario, then assert the Studio audit log recorded every call.
 */
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { createRequire } from "node:module";


if (!process.env.RAYOMAND_TEST_PASSWORD) { console.error("Set RAYOMAND_TEST_PASSWORD (and optionally RAYOMAND_TEST_USER) before running this check."); process.exit(2); }

const BASE = process.env.RAYOMAND_BASE || "http://localhost:3000";
const ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(ROOT, "mcp", "package.json"));
const sdkClient = require("@modelcontextprotocol/sdk/client/index.js");
const sdkStdio = require("@modelcontextprotocol/sdk/client/stdio.js");
const { Client } = sdkClient;
const { StdioClientTransport } = sdkStdio;
const DB = fs.readFileSync(path.join(ROOT, ".env"), "utf8").match(/^DATABASE_URL=(.*)$/m)[1].trim();
const SERVER = path.join(ROOT, "mcp", "dist", "index.js");

const results = [];
const rec = (step, ok, detail) => { results.push({ step, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${step} :: ${detail}`); };

const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: process.env.RAYOMAND_TEST_USER || 'archi', password: process.env.RAYOMAND_TEST_PASSWORD || '' }),
});
const cookie = login.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
rec("auth/login", login.status === 200, `status=${login.status}`);

const db = new pg.Client({ connectionString: DB });
await db.connect();

let tokenId = 0;
try {
    const create = await fetch(`${BASE}/api/mcp/tokens`, {
        method: "POST", headers: { "Content-Type": "application/json", cookie },
        body: JSON.stringify({ name: `live-mcp-${Date.now()}`, scopes: ["content:read", "content:write", "discovery:read", "discovery:write", "media:read", "system:read"], ttlDays: 90 }),
    });
    const payload = await create.json();
    tokenId = Number(payload?.id) || 0;
    rec("mcp/token-create", create.status === 201 && Boolean(payload?.token), `status=${create.status} id=${tokenId} scopes=${(payload?.scopes || []).join(" ")}`);
    rec("mcp/token-format", String(payload?.token || "").startsWith("rma_"), `prefix ok`);

    const whoami = await fetch(`${BASE}/api/mcp/whoami`, { headers: { authorization: `Bearer ${payload.token}` } });
    const who = await whoami.json();
    rec("mcp/whoami", whoami.status === 200 && who?.user?.role === "administrator", `status=${whoami.status} role=${who?.user?.role}`);

    const revokeBlocked = await fetch(`${BASE}/api/mcp/tokens`, { headers: { authorization: `Bearer ${payload.token}` } });
    rec("mcp/token-admin-only", revokeBlocked.status === 403, `status=${revokeBlocked.status}`);

    // ---- drive the MCP server over stdio ----
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [SERVER, "stdio"],
        env: { ...process.env, RAYOMAND_URL: BASE, RAYOMAND_TOKEN: payload.token, RAYOMAND_RATE_PER_MINUTE: "120" },
    });
    const client = new Client({ name: "rayomand-live-check", version: "1.0.0" });
    await client.connect(transport);
    rec("mcp/stdio-handshake", true, "connected");

    const tools = await client.listTools();
    rec("mcp/tools-list", tools.tools.length >= 40, `count=${tools.tools.length}`);
    const names = tools.tools.map(t => t.name);
    for (const expected of ["system.whoami", "content.posts.create", "content.posts.update", "content.posts.delete", "media.upload", "discovery.redirects.create", "api.request"]) {
        rec(`mcp/tool-present-${expected}`, names.includes(expected), `registered=${names.includes(expected)}`);
    }

    const call = async (name, args) => {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content || []).map(c => c.text || "").join(" ");
        return { ok: result.isError !== true, text, structured: result.structuredContent };
    };
    const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

    const identity = parse((await call("system.whoami", {})).text);
    rec("mcp/tool-whoami", identity?.user?.role === "administrator", `role=${identity?.user?.role} scopes=${(identity?.token?.scopes || []).length}`);

    const title = `MCP Live Post ${Date.now()}`;
    const created = parse((await call("content.posts.create", { fields: { title, status: "draft" }, content_html: "<p>Created through MCP.</p>" })).text);
    const postId = Number(created?.id || created?.data?.id) || 0;
    rec("mcp/create-post", postId > 0, `id=${postId} status=${created?.status || created?.data?.status}`);

    const updatedText = (await call("content.posts.update", { id: postId, fields: { status: "publish" } })).text;
    const updatedOk = !updatedText.includes("error") && updatedText.includes(String(postId));
    rec("mcp/publish-post", updatedOk, `text=${updatedText.slice(0, 120)}`);

    const listed = parse((await call("content.posts.list", { limit: 5 })).text);
    rec("mcp/list-posts", Array.isArray(listed?.items || listed), `items=${(listed?.items || listed || []).length}`);

    const dry = parse((await call("content.posts.update", { id: postId, fields: { status: "draft" }, dry_run: true })).text);
    rec("mcp/dry-run", dry?.dry_run === true && dry?.request?.method === "PATCH", `method=${dry?.request?.method} path=${dry?.request?.path}`);

    const blockedRaw = await client.callTool({ name: "content.posts.delete", arguments: { id: postId } });
    const blockedText = (blockedRaw.content || []).map(c => c.text || "").join(" ");
    rec("mcp/confirm-required", blockedRaw.isError === true && blockedText.includes("confirm=true"), `isError=${blockedRaw.isError} message=${blockedText.slice(0, 90)}`);

    const accessDenied = await client.callTool({ name: "users.list", arguments: {} });
    const deniedText = (accessDenied.content || []).map(c => c.text || "").join(" ");
    rec("mcp/scope-enforced", accessDenied.isError === true && deniedText.includes("users:read"), `isError=${accessDenied.isError} message=${deniedText.slice(0, 90)}`);

    const removedRaw = await client.callTool({ name: "content.posts.delete", arguments: { id: postId, confirm: true } });
    rec("mcp/delete-post-with-confirm", removedRaw.isError !== true, `isError=${removedRaw.isError}`);

    await new Promise((r) => setTimeout(r, 1500));
    const audit = await db.query("SELECT count(*)::int AS count FROM mcp_tool_calls WHERE token_id=$1", [tokenId]);
    rec("mcp/audit-recorded", audit.rows[0].count >= 5, `rows=${audit.rows[0].count}`);
    await client.close();
} catch (error) {
    rec("mcp/live-exception", false, String(error && error.message ? error.message : error).slice(0, 300));
} finally {
    if (tokenId) {
        const revoke = await fetch(`${BASE}/api/mcp/tokens/${tokenId}/revoke`, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: "{}" });
        rec("mcp/token-revoke", revoke.status === 200, `status=${revoke.status}`);
        await db.query("DELETE FROM mcp_tool_calls WHERE token_id=$1", [tokenId]).catch(() => {});
        await db.query("DELETE FROM api_tokens WHERE id=$1", [tokenId]).catch(() => {});
    }
    await db.end();
    fs.writeFileSync("C:/Users/archi/AppData/Local/Temp/mcp-live.json", JSON.stringify(results, null, 2));
    console.log("\nSUMMARY " + results.filter(r => r.ok).length + "/" + results.length);
    process.exit(0);
}