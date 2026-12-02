import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, idField, queryField } from "./common.js";

export function registerMailTools(registry: ToolRegistry): void {
    registry.register({
        name: "mail.settings.get", title: "Mail settings",
        description: "Read the workspace mail configuration.",
        scope: "mail:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/mail/settings" }),
    });

    registry.register({
        name: "mail.accounts.list", title: "Mail accounts",
        description: "List configured mail accounts.",
        scope: "mail:read",
        inputSchema: { query: queryField },
        plan: () => ({ method: "GET", path: "/api/mail/accounts" }),
    });

    registry.register({
        name: "mail.messages.list", title: "List messages",
        description: "List webmail messages in a folder.",
        scope: "mail:read",
        inputSchema: { folder: z.string().optional(), limit: z.number().int().min(1).max(200).optional(), query: queryField },
        plan: (args) => ({ method: "GET", path: "/api/webmail/messages", query: { folder: args.folder, limit: args.limit, ...args.query } }),
    });

    registry.register({
        name: "mail.messages.get", title: "Read message",
        description: "Read one webmail message.",
        scope: "mail:read",
        inputSchema: { id: idField, query: queryField },
        plan: (args) => ({ method: "GET", path: `/api/webmail/messages/${args.id}`, query: args.query }),
    });

    registry.register({
        name: "mail.send", title: "Send mail",
        description: "Send an email through the workspace mailbox. Requires confirm=true.",
        scope: "mail:write", destructive: true,
        inputSchema: {
            to: z.string().min(1), cc: z.string().optional(), bcc: z.string().optional(),
            subject: z.string().min(1), text: z.string().optional(), html: z.string().optional(),
            confirm, dry_run: dryRun,
        },
        plan: (args) => ({ method: "POST", path: "/api/webmail/send", body: { to: args.to, cc: args.cc, bcc: args.bcc, subject: args.subject, text: args.text, html: args.html } }),
    });
}