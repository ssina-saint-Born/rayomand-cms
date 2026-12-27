import { ok, fail, auth, readBody } from "@/lib/api";
import { getSmsSettings, setSmsSettings, toPublicSmsSettings, buyerStatusOptions, adminStatusOptions, SHORTCODE_GROUPS, EVENT_TYPES, SmsSettingsValidationError, SmsSettingsEncryptionError } from "@/lib/shop/sms";
import { gatewayOptions } from "@/lib/shop/sms-gateways-registry";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Legacy gateway credentials are read-only fallback data in sms_settings now;
// all new provider/gateway configuration lives in sms_provider_config via the
// SMS Center. These keys are never returned to or accepted from this legacy UI.
const LEGACY_GATEWAY_FIELDS = [
    "sms_gateway",
    "sms_gateway_username",
    "sms_gateway_password",
    "sms_gateway_sender",
    "sms_gateway_custom_url",
    "sms_gateway_custom_method",
    "sms_gateway_custom_headers",
    "sms_gateway_custom_body",
];
const LEGACY_GATEWAY_SECRET_KEYS = new Set(["sms_gateway_username", "sms_gateway_password", "sms_gateway_custom_headers"]);

export async function GET() {
    const { res } = (await auth("editor"));
    if (res)
        return res;
    try {
        const projected = toPublicSmsSettings(await getSmsSettings());
        for (const key of LEGACY_GATEWAY_FIELDS)
            delete projected[key];
        if (projected.secret_flags) {
            for (const key of LEGACY_GATEWAY_FIELDS)
                delete projected.secret_flags[key];
        }
        return ok({
            settings: projected,
            gateways: gatewayOptions(),
            buyerStatuses: buyerStatusOptions(),
            adminStatuses: adminStatusOptions(),
            shortcodes: SHORTCODE_GROUPS,
            events: EVENT_TYPES,
        });
    }
    catch {
        return fail("Could not load SMS settings.", 500);
    }
}
export async function POST(req: Request) {
    const { res } = (await auth("editor"));
    if (res)
        return res;
    try {
        const body = await readBody(req);
        const patch: Record<string, any> = body && typeof body === "object" && !Array.isArray(body) ? { ...body } : body;
        if (patch && typeof patch === "object" && !Array.isArray(patch)) {
            for (const key of LEGACY_GATEWAY_FIELDS)
                delete patch[key];
            if (Array.isArray(patch.clearSecrets)) {
                patch.clearSecrets = patch.clearSecrets.filter((key: unknown) => typeof key === "string" && !LEGACY_GATEWAY_SECRET_KEYS.has(key));
                if (!patch.clearSecrets.length)
                    delete patch.clearSecrets;
            }
        }
        const saved = toPublicSmsSettings(await setSmsSettings(patch));
        for (const key of LEGACY_GATEWAY_FIELDS)
            delete saved[key];
        if (saved.secret_flags) {
            for (const key of LEGACY_GATEWAY_FIELDS)
                delete saved.secret_flags[key];
        }
        return ok({ settings: saved });
    }
    catch (e: any) {
        if (e instanceof SmsSettingsValidationError)
            return fail(e.message, 400);
        if (e instanceof SmsSettingsEncryptionError)
            return fail(e.message, 500);
        return fail("Could not save SMS settings.", 500);
    }
}
