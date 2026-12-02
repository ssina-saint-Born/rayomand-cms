import { z } from "zod";
import type { CmsClient, HttpMethod } from "./client.js";
import type { McpIdentity } from "./identity.js";
import { reportCall } from "./audit.js";
import { cmsError, ToolError } from "./errors.js";

export type { HttpMethod };

export interface ToolPlan {
    method: HttpMethod;
    path: string;
    query?: Record<string, unknown>;
    body?: unknown;
}

export interface UploadPlan {
    path: string;
    field: string;
    filename: string;
    contentType: string;
    base64: string;
    fields?: Record<string, string>;
}

export interface ToolContext {
    client: CmsClient;
    identity: McpIdentity | null;
    identityError: string | null;
}

export interface ToolDefinition {
    name: string;
    title: string;
    description: string;
    scope: string;
    destructive?: boolean;
    inputSchema: Record<string, z.ZodTypeAny>;
    plan(args: any): ToolPlan;
    upload?(args: any): UploadPlan;
    present?(data: unknown, args: any): unknown;
    /** Extra per-tool validation, executed after the confirmation check. */
    guard?(args: any): void | Promise<void>;
}

const NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export class ToolRegistry {
    private readonly tools = new Map<string, ToolDefinition>();

    register(definition: ToolDefinition): this {
        if (!NAME_PATTERN.test(definition.name)) throw new Error(`Invalid tool name: ${definition.name}`);
        if (this.tools.has(definition.name)) throw new Error(`Duplicate tool: ${definition.name}`);
        this.tools.set(definition.name, definition);
        return this;
    }

    list(): ToolDefinition[] {
        return [...this.tools.values()];
    }

    get(name: string): ToolDefinition | undefined {
        return this.tools.get(name);
    }
}

/** Mirrors the CMS scope rules: `resource:*` and `*` cover narrower scopes. */
export function scopeAllows(granted: string[], required: string): boolean {
    if (!required) return true;
    const list = Array.isArray(granted) ? granted : [];
    if (list.includes("*") || list.includes(required)) return true;
    const [resource] = required.split(":");
    if (resource && list.includes(`${resource}:*`)) return true;
    return false;
}

export const confirmField: z.ZodTypeAny = z
    .boolean()
    .optional()
    .describe("Set to true to execute this destructive action. Omit to review the plan first.");

export const dryRunField: z.ZodTypeAny = z
    .boolean()
    .optional()
    .describe("Validate and describe the request without executing it.");

export class RateLimiter {
    private hits: number[] = [];

    constructor(private readonly perMinute: number) {}

    consume(now: number = Date.now()): void {
        const cutoff = now - 60_000;
        this.hits = this.hits.filter((at) => at > cutoff);
        if (this.hits.length >= this.perMinute) {
            throw new ToolError("RATE_LIMITED", 429, `Rate limit reached (${this.perMinute} calls per minute). Wait before calling another tool.`);
        }
        this.hits.push(now);
    }
}

function safePlan(definition: ToolDefinition, args: any): ToolPlan {
    try {
        return definition.plan(args);
    } catch (error) {
        return { method: "GET", path: "", body: undefined, ...{ planError: error instanceof Error ? error.message : String(error) } } as ToolPlan;
    }
}

function pathWithQuery(plan: ToolPlan): string {
    if (!plan.query) return plan.path;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(plan.query)) {
        if (value === undefined || value === null || value === "") continue;
        params.set(key, String(value));
    }
    const search = params.toString();
    return search ? `${plan.path}${plan.path.includes("?") ? "&" : "?"}${search}` : plan.path;
}

/**
 * Every tool call passes through here: scope check, destructive confirmation,
 * rate limit, optional dry run, execution, and the audit report.
 */
export async function runTool(definition: ToolDefinition, args: any, context: ToolContext, limiter: RateLimiter): Promise<unknown> {
    const started = Date.now();
    if (!context.identity) {
        throw new ToolError("NOT_CONFIGURED", 401, context.identityError || "The MCP token could not be verified. Check RAYOMAND_URL and RAYOMAND_TOKEN.");
    }
    if (!scopeAllows(context.identity.token.scopes, definition.scope)) {
        throw new ToolError("SCOPE_REQUIRED", 403, `This token does not include the "${definition.scope}" scope required by ${definition.name}.`);
    }
    if (definition.destructive && args?.confirm !== true) {
        throw new ToolError("CONFIRM_REQUIRED", 400, `${definition.name} is destructive. Call it again with confirm=true to execute it.`);
    }
    if (definition.guard) await definition.guard(args);
    limiter.consume();

    const plan = definition.plan(args);
    if (args?.dry_run === true) {
        return {
            dry_run: true,
            tool: definition.name,
            scope: definition.scope,
            destructive: Boolean(definition.destructive),
            request: { method: plan.method, path: pathWithQuery(plan), body: plan.body ?? null },
        };
    }

    try {
        let result: { status: number; data: unknown };
        if (definition.upload) {
            const upload = definition.upload(args);
            result = await context.client.upload(upload.path, upload);
        } else {
            result = await context.client.call(plan.method, plan.path, { query: plan.query, body: plan.body });
        }
        const payload = definition.present ? definition.present(result.data, args) : result.data;
        await reportCall(context.client, {
            tool: definition.name, scope: definition.scope, method: plan.method,
            path: pathWithQuery(plan), ok: true, statusCode: result.status,
            durationMs: Date.now() - started, args,
        });
        return payload ?? null;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await reportCall(context.client, {
            tool: definition.name, scope: definition.scope, method: plan.method,
            path: pathWithQuery(plan), ok: false, durationMs: Date.now() - started,
            statusCode: error instanceof ToolError ? error.status : undefined, error: message, args,
        });
        if (error instanceof ToolError) throw error;
        throw cmsError(0, message);
    }
}