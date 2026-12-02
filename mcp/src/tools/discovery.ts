import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, queryField } from "./common.js";

const redirectFields = {
    origin: z.string().min(1).describe("Path that should redirect, for example /old-article."),
    target: z.string().min(1).describe("Destination path or absolute https URL."),
    status_code: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(410), z.literal(451)]).optional(),
    format: z.enum(["exact", "regex"]).optional(),
    query_policy: z.enum(["preserve", "drop", "append"]).optional(),
    lang: z.string().optional(),
    priority: z.number().optional(),
    enabled: z.boolean().optional(),
};

export function registerDiscoveryTools(registry: ToolRegistry): void {
    registry.register({
        name: "discovery.redirects.list", title: "List redirects",
        description: "List search-intelligence redirect rules.",
        scope: "discovery:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/discovery/redirects" }),
        present: (data: any) => ({ items: Array.isArray(data) ? data : data?.items ?? [], total: Array.isArray(data) ? data.length : data?.total ?? 0 }),
    });

    registry.register({
        name: "discovery.redirects.create", title: "Create redirect",
        description: "Create a redirect rule. Public redirects apply immediately in development, within 45 seconds in production.",
        scope: "discovery:write",
        inputSchema: { ...redirectFields, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/discovery/redirects", body: { ...args, dry_run: undefined } }),
        present: (data: any) => ({ id: data?.id ?? null, origin: data?.origin ?? null, target: data?.target ?? null, status_code: data?.status_code ?? null }),
    });

    registry.register({
        name: "discovery.redirects.update", title: "Update redirect",
        description: "Update a redirect rule, for example to change its target or disable it.",
        scope: "discovery:write",
        inputSchema: { id: z.number().int().positive(), ...redirectFields, dry_run: dryRun },
        plan: (args) => ({ method: "PATCH", path: `/api/discovery/redirects/${args.id}`, body: { ...args, dry_run: undefined, id: undefined } }),
    });

    registry.register({
        name: "discovery.redirects.delete", title: "Delete redirect",
        description: "Delete a redirect rule. Requires confirm=true.",
        scope: "discovery:write", destructive: true,
        inputSchema: { id: z.number().int().positive(), confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/discovery/redirects/${args.id}` }),
    });

    registry.register({
        name: "discovery.plans.list", title: "List content plans",
        description: "List content plans.",
        scope: "discovery:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/discovery/plans" }),
    });

    registry.register({
        name: "discovery.plans.create", title: "Create content plan",
        description: "Create a content plan with items.",
        scope: "discovery:write",
        inputSchema: {
            title: z.string().min(1), brief: z.string().optional(), lang: z.string().optional(),
            status: z.string().optional(),
            items: z.array(z.record(z.any())).optional(),
            dry_run: dryRun,
        },
        plan: (args) => ({ method: "POST", path: "/api/discovery/plans", body: { ...args, dry_run: undefined } }),
        present: (data: any) => ({ id: data?.id ?? null, title: data?.title ?? null }),
    });

    registry.register({
        name: "discovery.plans.delete", title: "Delete content plan",
        description: "Delete a content plan. Requires confirm=true.",
        scope: "discovery:write", destructive: true,
        inputSchema: { id: z.number().int().positive(), confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/discovery/plans/${args.id}` }),
    });

    registry.register({
        name: "discovery.analyze", title: "Analyze content",
        description: "Run the SEO analysis for an entity (post, page, product).",
        scope: "discovery:read",
        inputSchema: {
            kind: z.enum(["post", "page", "product", "term", "location"]),
            id: z.number().int().positive(),
            dry_run: dryRun,
        },
        plan: (args) => ({ method: "POST", path: "/api/discovery/analyze", body: { kind: args.kind, id: args.id } }),
    });

    registry.register({
        name: "discovery.settings.get", title: "Search settings",
        description: "Read search-intelligence settings.",
        scope: "discovery:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/discovery/settings" }),
    });

    registry.register({
        name: "discovery.settings.update", title: "Update search settings",
        description: "Update search-intelligence settings.",
        scope: "discovery:write",
        inputSchema: { fields: z.record(z.any()), dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/discovery/settings", body: args.fields }),
    });

    registry.register({
        name: "discovery.links.suggestions", title: "Internal link suggestions",
        description: "Suggest internal links for content.",
        scope: "discovery:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/discovery/links/suggestions" }),
    });
}