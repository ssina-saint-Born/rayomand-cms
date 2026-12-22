import { auth } from "@/lib/api";
import { auditIdentity, recordSecurityEvent } from "@/lib/security/audit-log";
import { SMS_HUB_OPTION_KEY, loadSmsHubConfig, saveSmsHubConfig } from "@/lib/sms/hub-config";
import { hubError, hubSuccess } from "@/lib/sms/hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Administrator-only policy read. The hub envelope is used for consistency
// with the public hub endpoints; denials keep the standard CMS auth audit.
export async function GET() {
    const { res } = await auth("administrator");
    if (res)
        return hubError(res.status === 401 ? "unauthorized" : "forbidden_scope");
    try {
        const config = await loadSmsHubConfig();
        return hubSuccess("config_loaded", { config });
    }
    catch {
        return hubError("internal_error");
    }
}

export async function PUT(req: Request) {
    const { user, res } = await auth("administrator");
    if (res)
        return hubError(res.status === 401 ? "unauthorized" : "forbidden_scope");
    let body: unknown;
    try {
        body = await req.json();
    }
    catch {
        return hubError("invalid_request", { error: "Request body must be valid JSON." });
    }
    const saved = await saveSmsHubConfig(body);
    if (!saved.ok)
        return hubError("invalid_request", { error: saved.error });
    const ident = auditIdentity(req);
    await recordSecurityEvent({
        event: "settings.changed",
        actorUserId: user?.id ?? null,
        actorUsername: user?.username || "",
        targetType: "sms_hub",
        targetId: SMS_HUB_OPTION_KEY,
        ok: true,
        ip: ident.ip,
        userAgent: ident.userAgent,
        detail: {
            enabled: saved.config.enabled,
            anti_enumeration: saved.config.antiEnumeration,
            require_client_token_for_browser: saved.config.requireClientTokenForBrowser,
            purposes_enabled: Object.entries(saved.config.purposes).filter(([, p]) => p.enabled).map(([name]) => name),
        },
    });
    return hubSuccess("config_saved", { config: saved.config });
}