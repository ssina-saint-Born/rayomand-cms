import { z } from "zod";
import type { ToolRegistry } from "../toolkit.js";
import { dryRun } from "./common.js";

export function registerSettingsTools(registry: ToolRegistry): void {
    registry.register({
        name: "settings.get", title: "Site settings",
        description: "Read site settings such as title, description and language options.",
        scope: "settings:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/content/settings" }),
    });

    registry.register({
        name: "settings.update", title: "Update site settings",
        description: "Update site settings.",
        scope: "settings:write",
        inputSchema: { fields: z.record(z.any()), dry_run: dryRun },
        plan: (args) => ({ method: "POST", path: "/api/content/settings", body: args.fields }),
    });

    registry.register({
        name: "settings.languages.list", title: "Languages",
        description: "List the languages enabled for this workspace.",
        scope: "settings:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/content/languages" }),
    });

    registry.register({
        name: "settings.themes.list", title: "Themes",
        description: "List installed themes and packs.",
        scope: "settings:read",
        inputSchema: {},
        plan: () => ({ method: "GET", path: "/api/content/themes" }),
    });
}