import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, idField, limitField, offsetField, queryField, searchField, withBody, withQuery } from "./common.js";

const writeArgs = {
    fields: z.record(z.any()).optional().describe("Product/order/customer fields understood by the CMS."),
    body: z.record(z.any()).optional().describe("Extra JSON fields merged into the request."),
    confirm,
    dry_run: dryRun,
};

export function registerCommerceTools(registry: ToolRegistry): void {
    registry.register({
        name: "commerce.products.list", title: "List products",
        description: "List store products.",
        scope: "commerce:read",
        inputSchema: { q: searchField, status: z.string().optional(), limit: limitField, offset: offsetField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/commerce/products", query: withQuery({ q: args.q, status: args.status, limit: args.limit, offset: args.offset }, args.query) }),
    });

    registry.register({
        name: "commerce.products.get", title: "Get product",
        description: "Read one product by id.",
        scope: "commerce:read",
        inputSchema: { id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: `/api/commerce/products/${args.id}`, query: args.query }),
    });

    registry.register({
        name: "commerce.products.create", title: "Create product",
        description: "Create a store product.",
        scope: "commerce:write",
        inputSchema: writeArgs,
        plan: (args) => ({ method: "POST", path: "/api/commerce/products", body: withBody({ ...args.fields }, args.body) }),
        present: (data: any) => ({ id: data?.id ?? null, title: data?.title ?? null, status: data?.status ?? null }),
    });

    registry.register({
        name: "commerce.products.update", title: "Update product",
        description: "Update a product, for example price, stock or status.",
        scope: "commerce:write",
        inputSchema: { id: idField, ...writeArgs },
        plan: (args) => ({ method: "PATCH", path: `/api/commerce/products/${args.id}`, body: withBody({ ...args.fields }, args.body) }),
        present: (data: any) => ({ id: data?.id ?? null, title: data?.title ?? null, status: data?.status ?? null }),
    });

    registry.register({
        name: "commerce.products.delete", title: "Delete product",
        description: "Permanently delete a product. Requires confirm=true.",
        scope: "commerce:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/commerce/products/${args.id}` }),
    });

    registry.register({
        name: "commerce.orders.list", title: "List orders",
        description: "List orders.",
        scope: "commerce:read",
        inputSchema: { status: z.string().optional(), limit: limitField, offset: offsetField, q: searchField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/commerce/orders", query: withQuery({ status: args.status, limit: args.limit, offset: args.offset, q: args.q }, args.query) }),
    });

    registry.register({
        name: "commerce.orders.get", title: "Get order",
        description: "Read one order by id.",
        scope: "commerce:read",
        inputSchema: { id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: `/api/commerce/orders/${args.id}`, query: args.query }),
    });

    registry.register({
        name: "commerce.orders.set_status", title: "Change order status",
        description: "Move an order to another status, for example processing, completed or cancelled.",
        scope: "commerce:write",
        inputSchema: { id: idField, status: z.string(), fields: z.record(z.any()).optional(), dry_run: dryRun },
        plan: (args) => ({ method: "PATCH", path: `/api/commerce/orders/${args.id}`, body: { status: args.status, ...args.fields } }),
        present: (data: any) => ({ id: data?.id ?? null, status: data?.status ?? null }),
    });

    registry.register({
        name: "commerce.customers.list", title: "List customers",
        description: "List store customers.",
        scope: "commerce:read",
        inputSchema: { q: searchField, limit: limitField, offset: offsetField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/commerce/customers", query: withQuery({ q: args.q, limit: args.limit, offset: args.offset }, args.query) }),
    });

    registry.register({
        name: "commerce.coupons.list", title: "List coupons",
        description: "List store coupons.",
        scope: "commerce:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/commerce/coupons" }),
    });

    registry.register({
        name: "commerce.coupons.create", title: "Create coupon",
        description: "Create a store coupon.",
        scope: "commerce:write",
        inputSchema: writeArgs,
        plan: (args) => ({ method: "POST", path: "/api/commerce/coupons", body: withBody({ ...args.fields }, args.body) }),
    });

    registry.register({
        name: "commerce.reports.overview", title: "Commerce report",
        description: "Read commerce reporting totals.",
        scope: "commerce:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/commerce/reports" }),
    });

    registry.register({
        name: "commerce.tickets.list", title: "List support tickets",
        description: "List support tickets.",
        scope: "commerce:read",
        inputSchema: { status: z.string().optional(), limit: limitField, offset: offsetField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/commerce/tickets", query: withQuery({ status: args.status, limit: args.limit, offset: args.offset }, args.query) }),
    });

    registry.register({
        name: "commerce.tickets.reply", title: "Reply to a ticket",
        description: "Post a reply on a support ticket.",
        scope: "commerce:write",
        inputSchema: { id: idField, message: z.string().min(1), dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: `/api/commerce/tickets/${args.id}/reply`, body: { message: args.message } }),
    });

    registry.register({
        name: "commerce.reviews.moderate", title: "Moderate a review",
        description: "Approve or reject a product review.",
        scope: "commerce:write",
        inputSchema: { id: idField, status: z.string(), dry_run: dryRun },
        plan: (args) => ({ method: "PATCH", path: `/api/commerce/reviews/${args.id}`, body: { status: args.status } }),
    });
}

function args_query(): Record<string, unknown> {
    return {};
}