import { z } from "zod";
import type { ToolDefinition, ToolRegistry } from "../toolkit.js";
import { bodyField, confirm, dryRun, idField, limitField, offsetField, queryField, searchField, withBody, withQuery } from "./common.js";

const writeFields = {
    fields: z.record(z.any()).optional().describe(
        "Post or page fields. `content` is an array of blocks, for example [{type:\"paragraph\",data:{text:\"<p>Hello</p>\"}}]. " +
        "Plain HTML in the `content_html` field is converted to a paragraph block automatically.",
    ),
    content_html: z.string().optional().describe("Plain HTML body; converted into content blocks so the CMS editor can open it."),
    body: bodyField,
    confirm,
    dry_run: dryRun,
};

/** CMS content is an array of blocks; agents should be able to send plain HTML. */
function contentFields(args: any): Record<string, unknown> {
    const fields: Record<string, unknown> = { ...args.fields };
    const html = args.content_html;
    if (html !== undefined && fields.content === undefined) {
        fields.content = [{ type: "paragraph", data: { text: String(html) } }];
    }
    return fields;
}

function present(data: any, args: any) {
    const item = data?.post ?? data?.page ?? data?.item ?? data;
    return { id: item?.id ?? null, title: item?.title ?? null, status: item?.status ?? null, slug: item?.slug ?? null, data };
}

export function registerContentTools(registry: ToolRegistry): void {
    registry.register({
        name: "content.posts.list", title: "List posts",
        description: "List posts with status, limit and offset.",
        scope: "content:read",
        inputSchema: {
            status: z.string().optional(), limit: limitField, offset: offsetField, q: searchField,
            query: queryField,
        },
        plan: (args) => ({ method: "GET", path: "/api/content/posts", query: withQuery({ status: args.status, limit: args.limit, offset: args.offset, q: args.q }, args.query) }),
    });

    registry.register({
        name: "content.posts.get", title: "Get post",
        description: "Read one post by id.",
        scope: "content:read",
        inputSchema: { id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: `/api/content/posts/${args.id}`, query: args.query }),
    });

    registry.register({
        name: "content.posts.create", title: "Create post",
        description: "Create a post (draft by default).",
        scope: "content:write",
        inputSchema: writeFields,
        plan: (args) => ({ method: "POST", path: "/api/content/posts", body: withBody(contentFields(args), args.body) }),
        present,
    });

    registry.register({
        name: "content.posts.update", title: "Update post",
        description: "Update a post. Publish it by setting status to publish.",
        scope: "content:write",
        inputSchema: { id: idField, ...writeFields },
        plan: (args) => ({ method: "PATCH", path: `/api/content/posts/${args.id}`, body: withBody(contentFields(args), args.body) }),
        present,
    });

    registry.register({
        name: "content.posts.delete", title: "Delete post",
        description: "Permanently delete a post. Requires confirm=true.",
        scope: "content:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/content/posts/${args.id}` }),
    });

    registry.register({
        name: "content.pages.list", title: "List pages",
        description: "List pages.",
        scope: "content:read",
        inputSchema: { status: z.string().optional(), limit: limitField, offset: offsetField, q: searchField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/content/pages", query: withQuery({ status: args.status, limit: args.limit, offset: args.offset, q: args.q }, args.query) }),
    });

    registry.register({
        name: "content.pages.get", title: "Get page",
        description: "Read one page by id.",
        scope: "content:read",
        inputSchema: { id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: `/api/content/pages/${args.id}`, query: args.query }),
    });

    registry.register({
        name: "content.pages.create", title: "Create page",
        description: "Create a page.",
        scope: "content:write",
        inputSchema: writeFields,
        plan: (args) => ({ method: "POST", path: "/api/content/pages", body: withBody(contentFields(args), args.body) }),
        present,
    });

    registry.register({
        name: "content.pages.update", title: "Update page",
        description: "Update a page.",
        scope: "content:write",
        inputSchema: { id: idField, ...writeFields },
        plan: (args) => ({ method: "PATCH", path: `/api/content/pages/${args.id}`, body: withBody(contentFields(args), args.body) }),
        present,
    });

    registry.register({
        name: "content.pages.delete", title: "Delete page",
        description: "Permanently delete a page. Requires confirm=true.",
        scope: "content:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/content/pages/${args.id}` }),
    });

    registry.register({
        name: "content.categories.list", title: "List categories",
        description: "List content categories.",
        scope: "content:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/content/categories" }),
    });

    registry.register({
        name: "content.tags.list", title: "List tags",
        description: "List content tags.",
        scope: "content:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/content/tags" }),
    });

    registry.register({
        name: "content.search", title: "Search content",
        description: "Search across published content.",
        scope: "content:read",
        inputSchema: { q: z.string().describe("Search query."), limit: limitField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/content/search", query: withQuery({ q: args.q, limit: args.limit }, args.query) }),
    });
}