import { auth } from "@/lib/api";
import { auditIdentity, recordSecurityEvent } from "@/lib/security/audit-log";
import { hubError, hubSuccess } from "@/lib/sms/hub";
import { loadSmsSubsystemHooks, saveSmsSubsystemHooks, SMS_SUBSYSTEM_HOOKS_OPTION_KEY } from "@/lib/sms/subsystem-hooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Administrator-only policy for the opt-in LMS / Tickets / Assembly SMS hooks.
export async function GET() {
    const { res } = await auth("administrator");
    if (res)
        return hubError(res.status === 401 ? "unauthorized" : "forbidden_scope");
    try {
        return hubSuccess("config_loaded", { hooks: await loadSmsSubsystemHooks() });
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
    if (!body || typeof body !== "object" || Array.isArray(body))
        return hubError("invalid_request", { error: "Request body must be a JSON object." });
    const saved = await saveSmsSubsystemHooks(body);
    if (!saved.ok)
        return hubError("invalid_request", { error: saved.error });
    const ident = auditIdentity(req);
    await recordSecurityEvent({
        event: "settings.changed",
        actorUserId: user?.id ?? null,
        actorUsername: user?.username || "",
        targetType: "sms_subsystem_hooks",
        targetId: SMS_SUBSYSTEM_HOOKS_OPTION_KEY,
        ok: true,
        ip: ident.ip,
        userAgent: ident.userAgent,
        detail: {
            lms: saved.hooks.lms,
            tickets: saved.hooks.tickets,
            assembly: saved.hooks.assembly,
            lmsRequireExplicitOptIn: saved.hooks.lmsRequireExplicitOptIn,
        },
    });
    return hubSuccess("config_saved", { hooks: saved.hooks });
}
