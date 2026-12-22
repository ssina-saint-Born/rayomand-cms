import { isSmsProviderConfigured, loadSmsProviderConfig } from "@/lib/sms/config";
import { HUB_PURPOSES, loadSmsHubConfig } from "@/lib/sms/hub-config";
import { hubSuccess } from "@/lib/sms/hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Public, read-only discovery so any frontend can learn what the hub offers
// before integrating. Only enabled flags and public limits are exposed —
// never provider URLs, credentials, templates or keys.
export async function GET() {
    let providerConfigured = false;
    try {
        providerConfigured = isSmsProviderConfigured(await loadSmsProviderConfig());
    }
    catch {
        providerConfigured = false;
    }
    const config = await loadSmsHubConfig();
    const purposes: Record<string, { enabled: boolean }> = {};
    for (const purpose of HUB_PURPOSES)
        purposes[purpose] = { enabled: config.purposes[purpose].enabled };
    return hubSuccess("capabilities", {
        enabled: config.enabled,
        provider_configured: providerConfigured,
        purposes,
        otp: {
            length: config.otp.length,
            ttl_seconds: config.otp.ttlSeconds,
            resend_cooldown_seconds: config.otp.resendCooldownSeconds,
        },
        max_recipients_per_batch: config.maxRecipientsPerBatch,
        max_message_length: config.maxNotificationLength,
        auth_modes: {
            bearer: true,
            session: true,
            device_token_required_for_browser: config.requireClientTokenForBrowser,
            otp_scopes: ["sms:otp", "sms:write"],
            notify_scopes: ["sms:notify", "sms:write"],
        },
    });
}