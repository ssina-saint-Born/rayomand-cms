import { ok, fail, auth, readBody } from "@/lib/api";
import { auditIdentity, recordSecurityEvent } from "@/lib/security/audit-log";
import {
    SMS_PROVIDER_OPTION_KEY,
    isSmsProviderConfigured,
    loadSmsProviderConfig,
    saveSmsProviderConfig,
    toPublicSmsProviderConfig,
} from "@/lib/sms/config";
import { listProtocolPresets, testUnifiedSms } from "@/lib/sms/service";
import { gatewayOptions } from "@/lib/shop/sms-gateways-registry";
import { maskPhone, normalizePhone } from "@/lib/sms/phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    const { res } = await auth("administrator");
    if (res)
        return res;
    try {
        const config = await loadSmsProviderConfig();
        return ok({
            config: toPublicSmsProviderConfig(config),
            presets: listProtocolPresets(),
            gateways: gatewayOptions().filter((g) => g.id !== "unified"),
            configured: isSmsProviderConfigured(config),
        });
    }
    catch (e: any) {
        return fail(String(e?.message || "Could not load the SMS provider configuration."), 500);
    }
}

export async function PUT(req: Request) {
    const { user, res } = await auth("administrator");
    if (res)
        return res;
    const body = await readBody(req);
    const saved = await saveSmsProviderConfig(body);
    if (!saved.ok)
        return fail(saved.error, 400);
    const ident = auditIdentity(req);
    await recordSecurityEvent({
        event: "settings.changed",
        actorUserId: user?.id ?? null,
        actorUsername: user?.username || "",
        targetType: "sms_provider",
        targetId: SMS_PROVIDER_OPTION_KEY,
        ok: true,
        ip: ident.ip,
        userAgent: ident.userAgent,
        detail: {
            enabled: saved.config.enabled,
            mode: saved.config.mode,
            protocol: saved.config.protocol,
            profilePreset: saved.config.profilePreset,
            auth_type: saved.config.auth.type,
        },
    });
    return ok({
        config: toPublicSmsProviderConfig(saved.config),
        configured: isSmsProviderConfigured(saved.config),
    });
}

export async function POST(req: Request) {
    const { user, res } = await auth("administrator");
    if (res)
        return res;
    const body = await readBody(req);
    const action = String(body.action || "");
    if (action !== "test_send")
        return fail("Unknown action.", 400);

    let config;
    try {
        config = await loadSmsProviderConfig();
    }
    catch (e: any) {
        return fail(String(e?.message || "Could not load the SMS provider configuration."), 500);
    }
    const to = String(body.to ?? "").trim();
    const e164 = normalizePhone(to, config.defaultCountryCode);
    if (!e164)
        return fail("Invalid recipient phone number.", 400);

    const message = body.message === undefined || body.message === null ? undefined : String(body.message);
    const result = await testUnifiedSms(e164, message);

    const ident = auditIdentity(req);
    await recordSecurityEvent({
        event: "settings.changed",
        actorUserId: user?.id ?? null,
        actorUsername: user?.username || "",
        targetType: "sms_provider",
        targetId: "test_send",
        ok: result.ok,
        ip: ident.ip,
        userAgent: ident.userAgent,
        detail: { action: "test_send", recipient: maskPhone(e164) },
    });
    return ok(result);
}
