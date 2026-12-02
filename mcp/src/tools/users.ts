import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, idField, limitField, offsetField, queryField, searchField, withQuery } from "./common.js";

export function registerUserTools(registry: ToolRegistry): void {
    registry.register({
        name: "users.list", title: "List users",
        description: "List workspace users.",
        scope: "users:read",
        inputSchema: { role: z.string().optional(), q: searchField, limit: limitField, offset: offsetField, query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/content/users", query: withQuery({ role: args.role, q: args.q, limit: args.limit, offset: args.offset }, args.query) }),
    });

    registry.register({
        name: "users.get", title: "Get user",
        description: "Read one user by id.",
        scope: "users:read",
        inputSchema: { id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: `/api/content/users/${args.id}`, query: args.query }),
    });

    registry.register({
        name: "users.create", title: "Create user",
        description: "Create a user account.",
        scope: "users:write",
        inputSchema: { fields: z.record(z.any()), dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/content/users", body: args.fields }),
        present: (data: any) => ({ id: data?.id ?? null, username: data?.username ?? null, role: data?.role ?? null }),
    });

    registry.register({
        name: "users.update", title: "Update user",
        description: "Update a user account, for example role or profile.",
        scope: "users:write",
        inputSchema: { id: idField, fields: z.record(z.any()), dry_run: dryRun },
        plan: (args) => ({ method: "PATCH", path: `/api/content/users/${args.id}`, body: args.fields }),
        present: (data: any) => ({ id: data?.id ?? null, username: data?.username ?? null, role: data?.role ?? null }),
    });

    registry.register({
        name: "users.delete", title: "Delete user",
        description: "Delete a user account. Requires confirm=true.",
        scope: "users:write", destructive: true,
        inputSchema: { id: idField, confirm, dry_run: dryRun },
        plan: (args) => ({ method: "DELETE", path: `/api/content/users/${args.id}` }),
    });
}