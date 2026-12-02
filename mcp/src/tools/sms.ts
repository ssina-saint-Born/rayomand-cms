import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { confirm, dryRun, queryField } from "./common.js";

export function registerSmsTools(registry: ToolRegistry): void {
    registry.register({
        name: "sms.settings.get", title: "SMS settings",
        description: "Read the SMS gateway configuration and statuses.",
        scope: "sms:write",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/commerce/sms/settings" }),
    });

    registry.register({
        name: "sms.send", title: "Send SMS",
        description: "Send an SMS through the configured gateway. Requires confirm=true.",
        scope: "sms:write", destructive: true,
        inputSchema: { mobile: z.string().min(1), message: z.string().min(1), confirm, dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/commerce/sms/send", body: { mobile: args.mobile, message: args.message } }),
    });
}