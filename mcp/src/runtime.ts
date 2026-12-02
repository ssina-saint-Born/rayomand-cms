import { CmsClient } from "./client.js";
import { loadIdentity, type McpIdentity } from "./identity.js";
import { RateLimiter, type ToolContext, type ToolRegistry } from "./toolkit.js";
import type { McpConfig } from "./config.js";

export class Runtime {
    readonly client: CmsClient;
    readonly registry: ToolRegistry;
    private readonly limiter: RateLimiter;
    private identity: McpIdentity | null = null;
    private identityError: string | null = null;

    constructor(config: McpConfig, registry: ToolRegistry) {
        this.client = new CmsClient(config);
        this.registry = registry;
        this.limiter = new RateLimiter(config.ratePerMinute);
    }

    /** Verified once per process; a bad token surfaces as a tool error, not a crash. */
    async resolveIdentity(): Promise<McpIdentity | null> {
        if (this.identity || this.identityError) return this.identity;
        try {
            this.identity = await loadIdentity(this.client);
        } catch (error) {
            this.identityError = error instanceof Error ? error.message : String(error);
        }
        return this.identity;
    }

    context(): ToolContext {
        return { client: this.client, identity: this.identity, identityError: this.identityError };
    }

    rateLimiter(): RateLimiter {
        return this.limiter;
    }
}