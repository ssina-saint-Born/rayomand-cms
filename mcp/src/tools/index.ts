import { ToolRegistry } from "../toolkit.js";
import { registerSystemTools } from "./system.js";
import { registerContentTools } from "./content.js";
import { registerMediaTools } from "./media.js";
import { registerCommerceTools } from "./commerce.js";
import { registerAssemblyTools } from "./assembly.js";
import { registerLearningTools } from "./learning.js";
import { registerDiscoveryTools } from "./discovery.js";
import { registerMailTools } from "./mail.js";
import { registerSmsTools } from "./sms.js";
import { registerUserTools } from "./users.js";
import { registerSettingsTools } from "./settings.js";
import { registerPassthroughTools } from "./passthrough.js";

export function buildRegistry(): ToolRegistry {
    const registry = new ToolRegistry();
    registerSystemTools(registry);
    registerContentTools(registry);
    registerMediaTools(registry);
    registerCommerceTools(registry);
    registerAssemblyTools(registry);
    registerLearningTools(registry);
    registerDiscoveryTools(registry);
    registerMailTools(registry);
    registerSmsTools(registry);
    registerUserTools(registry);
    registerSettingsTools(registry);
    registerPassthroughTools(registry);
    return registry;
}

export { ToolRegistry };