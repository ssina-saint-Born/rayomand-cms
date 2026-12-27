import {
    SMS_PROTOCOL_PRESETS,
    isSmsProviderConfigured,
    loadSmsProviderConfig,
    type SmsProviderConfig,
} from "./config";
import { formatPhoneForProvider, maskPhone, normalizePhone } from "./phone";
import { executeProtocolRequest, type ProtocolSendInput, type ProtocolResult } from "./protocol";
import { redactSecrets } from "./ssrf";

export const MAX_SMS_MESSAGE_LENGTH = 2000;

export interface UnifiedSendInput {
    recipients: string[];
    message: string;
    templateId?: string;
    vars?: Record<string, string>;
    code?: string | number;
    sender?: string;
    sensitive?: boolean;
    dryRun?: boolean;
}

export interface UnifiedSendItem {
    mobile: string;
    ok: boolean;
    statusCode: number;
    providerMessageId: string | null;
    error?: string;
    attempts: number;
}

export interface UnifiedSendResult {
    ok: boolean;
    sent: number;
    failed: number;
    results: UnifiedSendItem[];
    error?: string;
}

export interface UnifiedTestResult {
    ok: boolean;
    statusCode: number;
    providerMessageId: string | null;
    error?: string;
}

function failResult(error: string): UnifiedSendResult {
    return { ok: false, sent: 0, failed: 0, results: [], error };
}

function sanitizeVars(vars: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!vars || typeof vars !== "object" || Array.isArray(vars))
        return out;
    for (const [k, v] of Object.entries(vars as Record<string, unknown>)) {
        if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(k))
            continue;
        let text = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
        // Variable values are serialized into "key:value" pattern lines: strip
        // CR/LF and every ASCII control character so untrusted values can never
        // truncate or inject forged lines during Gateway.parsePattern parsing.
        text = text.replace(/[\x00-\x1F\x7F]/g, " ");
        out[k] = text;
    }
    return out;
}

function legacyPatternMessage(message: string, templateId?: string, vars?: Record<string, string>): string {
    if (!templateId)
        return message;
    // Defense in depth on top of sanitizeVars: strip control characters and
    // colons from the serialized parts so a crafted template id or value can
    // never truncate or forge additional "key:value" lines.
    const safe = (text: unknown) => String(text ?? "").replace(/[\x00-\x1F\x7F:]/g, " ").trim();
    const lines = [`pattern:${safe(templateId)}`];
    for (const [k, v] of Object.entries(vars || {}))
        lines.push(`${k}:${safe(v)}`);
    return lines.join("\n");
}

interface PreparedRecipient {
    e164: string;
    formatted: string;
}

function prepareRecipients(
    config: SmsProviderConfig,
    recipients: string[],
): { valid: PreparedRecipient[]; invalid: UnifiedSendItem[] } {
    const valid: PreparedRecipient[] = [];
    const invalid: UnifiedSendItem[] = [];
    const seen = new Set<string>();
    for (const raw of recipients) {
        const e164 = normalizePhone(String(raw ?? ""), config.defaultCountryCode);
        if (!e164) {
            invalid.push({
                mobile: maskPhone(String(raw ?? "")),
                ok: false,
                statusCode: 0,
                providerMessageId: null,
                error: "Invalid recipient phone number.",
                attempts: 0,
            });
            continue;
        }
        if (seen.has(e164))
            continue;
        seen.add(e164);
        const formatted = formatPhoneForProvider(e164, config.recipientFormat, config.defaultCountryCode);
        if (!formatted) {
            invalid.push({
                mobile: maskPhone(e164),
                ok: false,
                statusCode: 0,
                providerMessageId: null,
                error: `Recipient cannot be formatted as ${config.recipientFormat}.`,
                attempts: 0,
            });
            continue;
        }
        valid.push({ e164, formatted });
    }
    return { valid, invalid };
}

async function dispatchLegacyBridge(
    config: SmsProviderConfig,
    recipients: PreparedRecipient[],
    message: string,
    input: UnifiedSendInput,
    msgVars: Record<string, string>,
): Promise<{ ok: boolean; statusCode: number; providerMessageId: string | null; error?: string; attempts: number }> {
    if (!config.legacyGatewayId)
        return { ok: false, statusCode: 0, providerMessageId: null, error: "legacyGatewayId is not configured.", attempts: 0 };
    if (config.legacyGatewayId === "unified")
        return { ok: false, statusCode: 0, providerMessageId: null, error: "The legacy bridge cannot target the unified gateway.", attempts: 0 };
    try {
        const registry = await import("../shop/sms-gateways-registry");
        const gateway = registry.gatewayById(config.legacyGatewayId);
        if (!gateway)
            return { ok: false, statusCode: 0, providerMessageId: null, error: `Legacy gateway "${config.legacyGatewayId}" was not found.`, attempts: 0 };
        const legacyMessage = input.templateId
            ? legacyPatternMessage(message, input.templateId, msgVars)
            : message;
        // Credentials configured in the SMS Center override legacy gateway
        // settings for this hop; omitted (undefined) values keep that fallback.
        let gatewayUsername: string | undefined;
        let gatewayPassword: string | undefined;
        const auth = config.auth;
        if (auth.type === "basic_auth" || auth.type === "body_fields") {
            if (auth.username)
                gatewayUsername = auth.username;
            if (auth.password)
                gatewayPassword = auth.password;
        }
        else if (auth.type === "api_key_header" || auth.type === "query_param") {
            if (auth.value)
                gatewayUsername = auth.value;
        }
        else if (auth.type === "bearer_token") {
            if (auth.token)
                gatewayUsername = auth.token;
        }
        const res = await registry.sendSms({
            mobile: recipients.map((r) => r.e164),
            message: legacyMessage,
            gateway: config.legacyGatewayId,
            ...(gatewayUsername !== undefined ? { gateway_username: gatewayUsername } : {}),
            ...(gatewayPassword !== undefined ? { gateway_password: gatewayPassword } : {}),
            gateway_sender: input.sender || config.sender || undefined,
            sensitive: !!input.sensitive,
            // Cycle guard: the registry must never auto-route this hop back
            // into the unified engine, even when automatic routing is enabled.
            viaBridge: true,
        });
        if (res === true)
            return { ok: true, statusCode: 200, providerMessageId: null, attempts: 1 };
        return {
            ok: false,
            statusCode: 0,
            providerMessageId: null,
            error: redactSecrets(typeof res === "string" ? res : "Legacy gateway failed."),
            attempts: 1,
        };
    }
    catch (e: any) {
        return {
            ok: false,
            statusCode: 0,
            providerMessageId: null,
            error: redactSecrets(String(e?.message || "Legacy gateway failed.")),
            attempts: 1,
        };
    }
}

async function dispatchWithConfig(config: SmsProviderConfig, input: UnifiedSendInput): Promise<UnifiedSendResult> {
    const rawMessage = String(input.message ?? "");
    const templateId = input.templateId ? String(input.templateId).trim() : undefined;
    const codeValue = input.code === undefined || input.code === null ? undefined : String(input.code);
    if (!templateId && !codeValue && !rawMessage.trim())
        return failResult("SMS message is empty.");
    if (rawMessage.length > MAX_SMS_MESSAGE_LENGTH)
        return failResult(`SMS message exceeds ${MAX_SMS_MESSAGE_LENGTH} characters.`);
    if (templateId && templateId.length > 128)
        return failResult("Template id is too long.");

    const recipientsRaw = Array.isArray(input.recipients) ? input.recipients.map((r) => String(r ?? "")) : [];
    if (!recipientsRaw.length)
        return failResult("No recipients were provided.");

    // Fail closed (zero outbound calls): a template send without pattern
    // support would call the provider with an empty {message} body. Normal
    // text/OTP sends are unaffected — they either carry a message or are
    // handled intentionally via the configured body template ({code}).
    if (config.mode === "protocol" && templateId && !rawMessage.trim() && config.patternSupport?.enabled !== true)
        return failResult("Pattern/template sends require patternSupport.enabled or a non-empty message.");

    const { valid, invalid } = prepareRecipients(config, recipientsRaw);
    if (!valid.length)
        return { ok: false, sent: 0, failed: invalid.length, results: invalid, error: "No valid recipients." };

    const msgVars = sanitizeVars(input.vars);
    const sender = (input.sender || config.sender || "").trim();
    const results: UnifiedSendItem[] = [...invalid];

    if (config.mode === "legacy_bridge") {
        const outcome = await dispatchLegacyBridge(config, valid, rawMessage, input, msgVars);
        for (const r of valid) {
            results.push({
                mobile: maskPhone(r.e164),
                ok: outcome.ok,
                statusCode: outcome.statusCode,
                providerMessageId: outcome.providerMessageId,
                ...(outcome.ok ? {} : { error: outcome.error }),
                attempts: outcome.attempts,
            });
        }
    }
    else {
        const batches: PreparedRecipient[][] = config.multiRecipientMode === "single_per_request"
            ? valid.map((r) => [r])
            : [valid];
        for (const batch of batches) {
            const protocolInput: ProtocolSendInput = {
                recipients: batch.map((r) => r.e164),
                recipientsFormatted: batch.map((r) => r.formatted),
                message: rawMessage,
                sender,
                ...(codeValue !== undefined ? { code: codeValue } : {}),
                ...(templateId ? { templateId } : {}),
                vars: msgVars,
                pattern: !!templateId,
            };
            let outcome: ProtocolResult;
            try {
                outcome = await executeProtocolRequest(config, protocolInput, { dryRun: !!input.dryRun });
            }
            catch (e: any) {
                outcome = {
                    ok: false,
                    statusCode: 0,
                    providerMessageId: null,
                    error: redactSecrets(String(e?.message || "SMS send failed.")),
                    attempts: 1,
                };
            }
            for (const r of batch) {
                results.push({
                    mobile: maskPhone(r.e164),
                    ok: outcome.ok,
                    statusCode: outcome.statusCode,
                    providerMessageId: outcome.providerMessageId,
                    ...(outcome.ok ? {} : { error: outcome.error }),
                    attempts: outcome.attempts,
                });
            }
        }
    }

    const sent = results.filter((r) => r.ok).length;
    const failed = results.length - sent;
    return {
        ok: sent > 0,
        sent,
        failed,
        results,
        ...(sent === 0 ? { error: results.find((r) => r.error)?.error || "SMS send failed." } : {}),
    };
}

export async function sendUnifiedSms(input: UnifiedSendInput): Promise<UnifiedSendResult> {
    let config: SmsProviderConfig;
    try {
        config = await loadSmsProviderConfig();
    }
    catch (e: any) {
        return failResult(String(e?.message || "Could not load the SMS provider configuration."));
    }
    if (!config.enabled)
        return failResult("The unified SMS provider is disabled.");
    if (!isSmsProviderConfigured(config))
        return failResult("The unified SMS provider is not fully configured.");
    return dispatchWithConfig(config, input);
}

// Connectivity test: never generates or echoes OTP codes and masks the number.
export async function testUnifiedSms(recipient: string, sampleMessage?: string): Promise<UnifiedTestResult> {
    let config: SmsProviderConfig;
    try {
        config = await loadSmsProviderConfig();
    }
    catch (e: any) {
        return { ok: false, statusCode: 0, providerMessageId: null, error: String(e?.message || "Could not load the SMS provider configuration.") };
    }
    const configured = config.mode === "legacy_bridge" ? !!config.legacyGatewayId : !!config.endpointUrl;
    if (!configured)
        return { ok: false, statusCode: 0, providerMessageId: null, error: "The SMS provider is not configured yet." };

    const e164 = normalizePhone(String(recipient ?? ""), config.defaultCountryCode);
    if (!e164)
        return { ok: false, statusCode: 0, providerMessageId: null, error: `Invalid recipient phone number: ${maskPhone(String(recipient ?? ""))}.` };

    const supplied = String(sampleMessage ?? "").trim();
    const message = supplied ? supplied.slice(0, 300) : "Rayomand CMS connectivity test message.";
    const res = await dispatchWithConfig({ ...config, enabled: true }, {
        recipients: [e164],
        message,
        sensitive: false,
    });
    const first = res.results[0];
    return {
        ok: !!first?.ok,
        statusCode: first?.statusCode ?? 0,
        providerMessageId: first?.providerMessageId ?? null,
        ...(first?.ok ? {} : { error: redactSecrets(first?.error || res.error || `Test to ${maskPhone(e164)} failed.`) }),
    };
}

export function listProtocolPresets() {
    return SMS_PROTOCOL_PRESETS.map((p) => ({
        profilePreset: p.profilePreset,
        label: p.label,
        description: p.description,
        protocol: p.protocol,
        method: p.method,
        authType: p.authType,
        fields: [...p.fields],
        defaultHeaders: { ...p.defaultHeaders },
        defaultBodyTemplate: p.defaultBodyTemplate,
        ...(p.defaultEndpointUrl ? { defaultEndpointUrl: p.defaultEndpointUrl } : {}),
        ...(p.defaultSuccessRule ? { defaultSuccessRule: p.defaultSuccessRule } : {}),
        ...(p.defaultPatternSupport ? { defaultPatternSupport: p.defaultPatternSupport } : {}),
    }));
}
