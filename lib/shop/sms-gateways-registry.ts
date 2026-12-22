import { Gateway, type GatewaySendResult, type GatewayContext } from "./sms-gateways";
import { LoggerGateway, MeliPayamakGateway, KaveNegarGateway, SmsIrGateway, IpPanelGateway, GhasedakGateway, FarazSmsGateway } from "./sms-gateways";
import { BaleGateway, LogisticSmsGateway, MsgWayGateway, SoapGateway } from "./sms-gateways-http";
import { httpGateways } from "./sms-gateways-http-registry";
import { soapGateways } from "./sms-gateways-soap-registry";
import { splitMobiles, getSmsSettings } from "./sms";
import { insertSmsArchive } from "./sms-tags";
import { sendUnifiedSms } from "../sms/service";
import { isSmsProviderConfigured, loadSmsProviderConfig } from "../sms/config";
import { redactSecrets, redactUrl } from "../sms/ssrf";
import { maskPhone } from "../sms/phone";

// Registry-level context extension: the sensitive redaction flag rides on the
// gateway context so UnifiedGateway can forward it to the unified engine and
// the legacy bridge keeps the marker when it bridges a send back here.
type RegistryGatewayContext = GatewayContext & { sensitive?: boolean };

// Archive-safe provider error text: redactSecrets() covers query tokens, URL
// userinfo and Bearer/Basic credentials; the path pass additionally strips
// path-embedded API keys (e.g. https://api.example.com/v1/<key>/send) so they
// never land in plaintext inside sms_archive.
function redactArchiveResult(text: string): string {
    let out = redactSecrets(text);
    out = out.replace(/(https?:\/\/[^\s'"]+)/gi, (m) => {
        try {
            const url = new URL(m);
            url.pathname = url.pathname
                .split("/")
                .map((seg) => (/^[A-Za-z0-9_-]{12,}$/.test(seg) && /[A-Za-z]/.test(seg) && /\d/.test(seg) ? "***" : seg))
                .join("/");
            return redactUrl(url.toString());
        }
        catch {
            return m;
        }
    });
    return out;
}

// Opt-in bridge: routes any commerce SMS through the globally configured
// unified protocol provider (or its legacy_bridge target).
class UnifiedGateway extends Gateway {
    id = "unified";
    name = "Unified SMS provider (global protocol bridge)";

    async send(): Promise<GatewaySendResult> {
        const ctx: RegistryGatewayContext = this.ctx;
        const pattern = this.isPattern() ? this.parsePattern() : null;
        const res = await sendUnifiedSms({
            recipients: this.ctx.mobiles,
            message: pattern ? "" : this.ctx.message,
            ...(pattern ? { templateId: pattern.code, vars: pattern.vars } : {}),
            sender: this.ctx.sender || undefined,
            // Forward the redaction marker (including when the send was bridged
            // back from the legacy bridge) so sensitive bodies stay redacted.
            sensitive: ctx.sensitive,
        });
        if (res.ok)
            return { ok: true };
        // Prefer the specific per-recipient error (e.g. a landline rejected by
        // the unified phone parser) over the generic aggregate error.
        const error = res.results.find((r) => r.error)?.error || res.error || "Unified SMS send failed.";
        return { ok: false, error };
    }
}

// SOAP and URL gateways come from declarative tables; API clients reuse the
// parameterised drivers so inherited IDs behave like their parent drivers.
export function buildGateways(): Gateway[] {
    const list: Gateway[] = [
        new LoggerGateway(),
        new UnifiedGateway(),
        ...soapGateways(),
        ...httpGateways(),

        new MsgWayGateway(),
        new BaleGateway(),
        new LogisticSmsGateway(),

        new MeliPayamakGateway("melipayamak_unified", "melipayamak.com — ملی پیامک"),
        new MeliPayamakGateway("melipayamakpattern", "melipayamak.com — ملی پیامک خدماتی"),
        new KaveNegarGateway("kavenegar", "KaveNegar.com — کاوه نگار"),
        new KaveNegarGateway("kavenegar_lookUp", "KaveNegar.com — کاوه نگار Lookup"),
        new SmsIrGateway("smsir-new", "SMS.ir (کلید دسترسی)"),
        new IpPanelGateway("ippanel-token", "ippanel.com (کلید دسترسی)"),
        new IpPanelGateway("maxsms", "MaxSMS.co — مکس اس ام اس"),
        new IpPanelGateway("modirpayamak", "ModirPayamak.com — مدیر پیامک"),
        new GhasedakGateway("ghasedak", "Ghasedak.me — قاصدک"),
        new FarazSmsGateway("farazsms", "FarazSMS.com — فراز اس ام اس"),

        // PanelSMS20 shares the RKASMS SOAP endpoint and operation.
        new SoapGateway("panelsms20", "PanelSMSPayam.ir — اس ام اس پیام", {
            wsdl: "https://rkasms.ir/services/SMSServices.asmx?WSDL",
            operation: "Send",
            perMobile: true,
            args: (c, to) => ({ userName: c.username, password: c.password, msg: c.message, from: c.sender, to, isFlashSend: false }),
            success: (v) => Number(v) === 1,
        }),
    ];
    return list;
}

let cache: Gateway[] | null = null;

export function allGateways(): Gateway[] {
    if (!cache)
        cache = buildGateways();
    return cache;
}

export function gatewayById(id: string): Gateway | undefined {
    return allGateways().find((g) => g.id === id);
}

// Sorted id → label, used by the settings dropdown.
export function gatewayOptions(): { id: string; name: string }[] {
    return allGateways()
        .map((g) => ({ id: g.id, name: g.name }))
        .sort((a, b) => a.name.localeCompare(b.name, "fa"));
}

export interface SendSmsInput {
    mobile: string | string[];
    message: string;
    type?: number;
    post_id?: number;
    post_type?: string;
    // Gateway override; defaults to the configured one.
    gateway?: string;
    gateway_username?: string;
    gateway_password?: string;
    gateway_sender?: string;
    settings?: Record<string, any>;
    // When true the archived message body is redacted (e.g. OTP codes).
    sensitive?: boolean;
    // Internal legacy-bridge hop (set by lib/sms/service.ts): never auto-routes
    // back to the unified engine, keeping the call graph strictly acyclic.
    viaBridge?: boolean;
}

export interface SmsArchiveEntry {
    post_id?: number;
    post_type?: string;
    type?: number;
    reciever: string;
    message: string;
    sender: string;
    result: string;
    // When true the message body is redacted and recipients are masked.
    sensitive?: boolean;
}

// Shared redacted archive write: one redaction contract everywhere, so the SMS
// Hub can log OTP/2FA/notification records without duplicating SQL. Never
// throws — an archive failure must never break the send path.
export async function recordSmsArchive(entry: SmsArchiveEntry): Promise<void> {
    try {
        const reciever = entry.sensitive
            ? String(entry.reciever || "").split(",").map((m) => maskPhone(m.trim())).filter(Boolean).join(",")
            : String(entry.reciever || "");
        await insertSmsArchive({
            post_id: Number(entry.post_id || 0),
            post_type: String(entry.post_type || ""),
            type: Number(entry.type || 0),
            reciever,
            message: entry.sensitive ? "[REDACTED SENSITIVE MESSAGE]" : String(entry.message || ""),
            sender: String(entry.sender || ""),
            result: entry.result === "_ok_" ? "_ok_" : redactArchiveResult(String(entry.result || "")),
        });
    }
    catch {
        // Archive logging must never break the OTP/2FA/notification path.
    }
}

// Validate recipients, send through the configured gateway, and archive the
// outcome. Return true on success or an error string on failure.
export async function sendSms(data: SendSmsInput): Promise<true | string> {
    const settings = data.settings || (await getSmsSettings());
    const message = String(data.message ?? "");
    const mobiles = splitMobiles(data.mobile ?? "");

    if (!mobiles.length)
        return "The mobile number is empty or invalid.";
    if (!message.trim())
        return "The SMS text is empty.";

    const configuredGateway = String(settings.sms_gateway || "logger");

    // Step 2C — automatic unified routing: every commerce send flows through
    // the single unified engine whenever the provider is enabled and configured.
    // Explicit gateway overrides (including the legacy-bridge hop) and the
    // unified gateway itself are excluded, so the call graph stays acyclic and
    // an explicitly selected-but-disabled unified provider fails closed instead
    // of silently switching to another third-party gateway.
    let gatewayId = data.gateway || configuredGateway;
    let autoRouted = false;
    if (!data.viaBridge && !data.gateway && configuredGateway !== "unified") {
        try {
            const config = await loadSmsProviderConfig();
            if (config.enabled && isSmsProviderConfigured(config)) {
                gatewayId = "unified";
                autoRouted = true;
            }
        }
        catch { /* unreadable provider config: keep the configured legacy gateway */ }
    }

    const gateway = gatewayById(gatewayId);
    if (!gateway)
        return `SMS gateway "${gatewayId}" was not found.`;

    // Auto-routed sends must not inherit the legacy Commerce sender: only an
    // explicit per-call sender is forwarded so the Unified Provider's own
    // configured sender takes precedence.
    const sender = data.gateway_sender ?? (autoRouted ? "" : String(settings.sms_gateway_sender ?? ""));
    const ctx: RegistryGatewayContext = {
        username: data.gateway_username ?? String(settings.sms_gateway_username ?? ""),
        password: data.gateway_password ?? String(settings.sms_gateway_password ?? ""),
        sender,
        mobiles,
        message,
        settings,
        sensitive: data.sensitive,
    };
    gateway.ctx = ctx;
    gateway.failedNumbers = {};

    let result: any;
    try {
        const out = await gateway.send();
        result = out.ok ? true : (out.error || "Unknown gateway error.");
    }
    catch (e: any) {
        result = e?.message || String(e);
    }

    if (typeof result !== "boolean" && typeof result !== "string")
        result = JSON.stringify(result);
    // Redact provider error text once: the same redacted string is returned to
    // callers and archived, so URL/path/query-embedded secrets (API keys in
    // provider URLs or responses) never land in plaintext in sms_archive.
    if (result !== true)
        result = redactArchiveResult(String(result));

    const senderDetails = `${gateway.name} ( ${gateway.ctx.sender || "unspecified"} )`;
    await recordSmsArchive({
        post_id: Number(data.post_id || 0),
        post_type: String(data.post_type || ""),
        type: Number(data.type || 0),
        reciever: mobiles.join(","),
        message,
        sender: senderDetails,
        result: result === true ? "_ok_" : result,
        sensitive: !!data.sensitive,
    });

    return result;
}
