import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildRegistry } from "../src/tools/index.js";
import { RateLimiter, runTool, scopeAllows, type ToolContext, type ToolDefinition } from "../src/toolkit.js";
import { ToolError } from "../src/errors.js";
import { loadConfig } from "../src/config.js";

const projectRoot = path.join(import.meta.dirname, "..", "..");

interface Call { method?: string; path: string; init?: any; upload?: any; field?: string }

function fakeContext(scopes: string[]): { context: ToolContext; calls: Call[] } {
    const calls: Call[] = [];
    const client: any = {
        async call(method: string, p: string, init: any) {
            calls.push({ method, path: p, init });
            return { status: 200, ok: true, data: { path: p, method, ok: true } };
        },
        async upload(p: string, request: any) {
            calls.push({ path: p, upload: request.path, field: request.field });
            return { status: 201, ok: true, data: { id: 1 } };
        },
    };
    return {
        context: {
            client,
            identity: { cms: "Rayomand CMS", token: { id: 7, name: "test", scopes }, user: { id: 2, username: "archi", display_name: "archi", role: "administrator" } },
            identityError: null,
        },
        calls,
    };
}

const registry = buildRegistry();
const allTools = registry.list();

test("tool catalog is complete and well formed", () => {
    assert.ok(allTools.length >= 40, `expected at least 40 tools, got ${allTools.length}`);
    const names = new Set<string>();
    for (const tool of allTools) {
        assert.ok(!names.has(tool.name), `duplicate tool ${tool.name}`);
        names.add(tool.name);
        assert.match(tool.name, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, `bad name ${tool.name}`);
        assert.ok(tool.description.length > 10, `${tool.name} needs a description`);
        assert.match(tool.scope, /^(\*|[a-z][a-z0-9_]*:(\*|[a-z][a-z0-9_]*))$/, `${tool.name} has an invalid scope`);
        const plan = planOf(tool);
        assert.ok(plan?.path?.startsWith("/"), `${tool.name} must plan an absolute path`);
        if (tool.destructive) {
            assert.ok(Object.keys(tool.inputSchema).includes("confirm"), `${tool.name} must expose confirm`);
        }
    }
});

test("every tool maps to a CMS route that exists", () => {
    const missing: string[] = [];
    for (const tool of allTools) {
        const plan = planOf(tool);
        if (!plan?.path?.startsWith("/")) continue;
        const dynamicSegments = ["1", "sample"];
        const candidates = new Set<string>([plan.path]);
        for (const segment of dynamicSegments) candidates.add(plan.path.replace(new RegExp(`/${segment}(?=/|$)`), "/[id]"));
        candidates.add(parent(plan.path));
        candidates.add(`${parent(plan.path)}/[id]`);
        const grandparent = parent(parent(plan.path));
        candidates.add(`${grandparent}/[id]/reply`);
        const found = [...candidates].some((candidate) => fs.existsSync(routeFile(candidate)));
        if (!found) missing.push(`${tool.name} -> ${plan.path}`);
    }
    assert.deepEqual(missing, [], `tools without a matching route: ${missing.join(", ")}`);
});

test("scope rules mirror the CMS", () => {
    assert.equal(scopeAllows(["content:read"], "content:read"), true);
    assert.equal(scopeAllows(["content:read"], "content:write"), false);
    assert.equal(scopeAllows(["media:*"], "media:write"), true);
    assert.equal(scopeAllows(["*"], "settings:write"), true);
    assert.equal(scopeAllows([], "content:read"), false);
});

test("missing scope is rejected before any request", async () => {
    const { context, calls } = fakeContext(["content:read"]);
    await assert.rejects(
        runTool(registry.get("content.posts.create")!, { fields: { title: "x" } }, context, new RateLimiter(10)),
        (error: ToolError) => error.code === "SCOPE_REQUIRED" && error.status === 403,
    );
    assert.equal(calls.length, 0);
});

test("destructive tools require an explicit confirmation", async () => {
    const { context, calls } = fakeContext(["content:write"]);
    const tool = registry.get("content.posts.delete")!;
    await assert.rejects(
        runTool(tool, { id: 5 }, context, new RateLimiter(10)),
        (error: ToolError) => error.code === "CONFIRM_REQUIRED",
    );
    assert.equal(calls.length, 0);

    await runTool(tool, { id: 5, confirm: true }, context, new RateLimiter(10));
    assert.equal(calls[0]?.method, "DELETE");
    assert.equal(calls[0]?.path, "/api/content/posts/5");
});

test("dry run describes the request without executing it", async () => {
    const { context, calls } = fakeContext(["content:write"]);
    const result: any = await runTool(registry.get("content.posts.update")!, { id: 9, fields: { status: "publish" }, dry_run: true }, context, new RateLimiter(10));
    assert.equal(result.dry_run, true);
    assert.equal(result.request.method, "PATCH");
    assert.equal(result.request.path, "/api/content/posts/9");
    assert.deepEqual(result.request.body, { status: "publish" });
    assert.equal(calls.filter((call) => call.path === "/api/mcp/audit").length, 0);
});

test("read tools call the CMS and report audit", async () => {
    const { context, calls } = fakeContext(["content:read"]);
    const result: any = await runTool(registry.get("content.posts.list")!, { limit: 5 }, context, new RateLimiter(10));
    assert.equal(result.ok, true);
    const listCall = calls.find((call) => call.path.startsWith("/api/content/posts"));
    assert.ok(listCall, "expected a posts list call");
    assert.equal(listCall?.init?.query?.limit, 5);
    assert.ok(calls.some((call) => call.path === "/api/mcp/audit"), "expected an audit report");
});

test("rate limiter blocks bursts", async () => {
    const { context } = fakeContext(["system:read"]);
    const limiter = new RateLimiter(2);
    const tool = registry.get("system.health")!;
    await runTool(tool, {}, context, limiter);
    await runTool(tool, {}, context, limiter);
    await assert.rejects(runTool(tool, {}, context, limiter), (error: ToolError) => error.code === "RATE_LIMITED");
});

test("escape hatch is allowlisted and needs confirmation when destructive", async () => {
    const { context, calls } = fakeContext(["*"]);
    const tool = registry.get("api.request")!;
    await assert.rejects(runTool(tool, { method: "POST", path: "/api/auth/login", body: {} }, context, new RateLimiter(10)), (error: ToolError) => error.code === "INVALID_ARGUMENTS");
    await assert.rejects(runTool(tool, { method: "POST", path: "/not-a-cms-route", body: {} }, context, new RateLimiter(10)), (error: ToolError) => error.code === "INVALID_ARGUMENTS");
    await assert.rejects(runTool(tool, { method: "POST", path: "/content/posts/3", destructive: true, body: {} }, context, new RateLimiter(10)), (error: ToolError) => error.code === "CONFIRM_REQUIRED");
    await runTool(tool, { method: "GET", path: "/api/content/posts" }, context, new RateLimiter(10));
    assert.ok(calls.some((call) => call.path === "/api/content/posts"));
});

test("media upload plans a multipart request", async () => {
    const { context, calls } = fakeContext(["media:write"]);
    const tool = registry.get("media.upload")!;
    await runTool(tool, { filename: "a.png", content_type: "image/png", base64: "aGVsbG8=" }, context, new RateLimiter(10));
    assert.equal(calls[0]?.upload, "/api/content/media");
    assert.equal((calls[0] as any).field, "file");
});

test("configuration refuses to leak a token over plain http", () => {
    assert.throws(() => loadConfig({ RAYOMAND_URL: "https://cms.example.com" } as any), /RAYOMAND_TOKEN is required/);
    assert.throws(() => loadConfig({ RAYOMAND_URL: "http://cms.example.com", RAYOMAND_TOKEN: "rma_x" } as any), /plain HTTP/);
    const config = loadConfig({ RAYOMAND_URL: "http://localhost:3000/", RAYOMAND_TOKEN: "rma_x" } as any);
    assert.equal(config.baseUrl, "http://localhost:3000");
    assert.equal(config.token, "rma_x");
    const relaxed = loadConfig({ RAYOMAND_URL: "http://cms.example.com", RAYOMAND_TOKEN: "rma_x", MCP_ALLOW_INSECURE: "1" } as any);
    assert.equal(relaxed.baseUrl, "http://cms.example.com");
    assert.throws(() => loadConfig({ RAYOMAND_URL: "https://cms.example.com", RAYOMAND_TOKEN: "secret" } as any), /starts with rma_/);
});

function planOf(tool: ToolDefinition, args: Record<string, unknown> = sampleArgs(tool)) {
    try {
        return tool.plan(args);
    } catch {
        return null;
    }
}

function sampleArgs(tool: ToolDefinition): Record<string, unknown> {
    const args: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(tool.inputSchema)) {
        const parsed = (schema as any)?._def?.typeName;
        if (parsed === "ZodNumber" || String(parsed) === "ZodNumber") args[key] = 1;
        else if (key.endsWith("_id") || key === "id") args[key] = 1;
        else if (key === "path") args[key] = "/content/posts";
        else if (key === "method") args[key] = "GET";
        else if (key === "base64") args[key] = "aGVsbG8=";
        else if (key === "filename") args[key] = "a.png";
        else if (key === "content_type") args[key] = "image/png";
        else if (key.endsWith("fields")) args[key] = { title: "x" };
        else if (key.startsWith("enable") || key === "confirm") args[key] = true;
        else args[key] = "sample";
    }
    return args;
}

function parent(value: string): string {
    const segments = value.split("/").filter(Boolean);
    segments.pop();
    return `/${segments.join("/")}`;
}

/** CMS routes live under app/api; tool paths either start with /api or /. */
function routeFile(candidate: string): string {
    const stripped = candidate.replace(/^\//, "");
    const rest = stripped.startsWith("api/") ? stripped.slice(4) : stripped;
    return path.join(projectRoot, "app", "api", ...rest.split("/").filter(Boolean), "route.ts");
}