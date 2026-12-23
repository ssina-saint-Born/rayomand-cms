import { getDb } from "../db";
import { isSmsProviderConfigured, loadSmsProviderConfig } from "./config";
import { loadSmsHubConfig } from "./hub-config";
import { sendUnifiedSms } from "./service";
import { maskPhone, parsePhone } from "./phone";
import { redactSecrets } from "./ssrf";
import { recordSmsArchive } from "../shop/sms-gateways-registry";

// Step 4C — opt-in SMS hooks for LMS, Tickets and Forum/Assembly. Configuration
// lives in the existing options table (no schema change); every hook defaults
// to false so a site never sends subsystem SMS until an administrator opts in.

export type SmsSubsystem = "lms" | "tickets" | "assembly";

export interface SmsSubsystemHooks {
    lms: boolean;
    tickets: boolean;
    assembly: boolean;
    lmsRequireExplicitOptIn: boolean;
}

export const SMS_SUBSYSTEM_HOOKS_OPTION_KEY = "sms_subsystem_hooks";

const HOOK_KEYS = new Set(["lms", "tickets", "assembly", "lmsRequireExplicitOptIn"]);
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function defaultSmsSubsystemHooks(): SmsSubsystemHooks {
    return { lms: false, tickets: false, assembly: false, lmsRequireExplicitOptIn: true };
}

export function parseSmsSubsystemHooks(input: unknown): { ok: true; hooks: SmsSubsystemHooks } | { ok: false; error: string } {
    if (input === undefined || input === null)
        return { ok: true, hooks: defaultSmsSubsystemHooks() };
    if (typeof input !== "object" || Array.isArray(input))
        return { ok: false, error: "Configuration payload must be an object." };
    const raw = input as Record<string, unknown>;
    for (const key of Object.keys(raw)) {
        if (BLOCKED_KEYS.has(key) || !HOOK_KEYS.has(key))
            return { ok: false, error: `Unknown SMS subsystem hook setting: ${key}` };
    }
    const base = defaultSmsSubsystemHooks();
    const hooks: SmsSubsystemHooks = { ...base };
    for (const key of HOOK_KEYS as Set<keyof SmsSubsystemHooks>) {
        if (raw[key] === undefined || raw[key] === null)
            continue;
        if (typeof raw[key] !== "boolean")
            return { ok: false, error: `${key} must be a boolean.` };
        hooks[key] = raw[key] as boolean;
    }
    return { ok: true, hooks };
}

// Missing row, unreadable JSON or an invalid stored payload all fall back to
// the disabled default (fail closed).
export async function loadSmsSubsystemHooks(): Promise<SmsSubsystemHooks> {
    let row: { value?: string } | undefined;
    try {
        row = await getDb().one("SELECT value FROM options WHERE name=$1", SMS_SUBSYSTEM_HOOKS_OPTION_KEY);
    }
    catch {
        return defaultSmsSubsystemHooks();
    }
    if (!row?.value)
        return defaultSmsSubsystemHooks();
    let parsed: unknown;
    try {
        parsed = JSON.parse(String(row.value));
    }
    catch {
        return defaultSmsSubsystemHooks();
    }
    const res = parseSmsSubsystemHooks(parsed);
    return res.ok ? res.hooks : defaultSmsSubsystemHooks();
}

export async function saveSmsSubsystemHooks(input: unknown): Promise<{ ok: true; hooks: SmsSubsystemHooks } | { ok: false; error: string }> {
    const res = parseSmsSubsystemHooks(input);
    if (!res.ok)
        return res;
    await getDb().execute(
        "INSERT INTO options (name,value) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value",
        SMS_SUBSYSTEM_HOOKS_OPTION_KEY,
        JSON.stringify(res.hooks),
    );
    return { ok: true, hooks: res.hooks };
}

export interface SubsystemSmsInput {
    subsystem: SmsSubsystem;
    userId?: number;
    mobile?: string;
    title: string;
    body: string;
    eventKey: string;
    sensitive?: boolean;
}

export interface SubsystemSmsResult {
    ok: boolean;
    skipped?: boolean;
    reason?: string;
    error?: string;
}

const SUBSYSTEMS = new Set<SmsSubsystem>(["lms", "tickets", "assembly"]);

// Archive post_type values match the documented operator labels.
function archivePostType(subsystem: SmsSubsystem): string {
    return subsystem === "tickets" ? "sms_ticket" : `sms_${subsystem}`;
}

// Mirrors renderHubTemplate() in lib/sms/hub.ts without importing that
// server-request module (keeps this layer free of next/headers dependencies).
function renderSafeTemplate(template: string, vars: Record<string, string>): string {
    return String(template).replace(/\{(code|app_name|ttl_minutes|title|message)\}/g, (_, key: string) => vars[key] ?? "");
}

function cleanText(value: unknown): string {
    return String(value ?? "").replace(/[\x00-\x1F\x7F]+/g, " ").replace(/\s+/g, " ").trim();
}

export async function dispatchSubsystemSms(input: SubsystemSmsInput): Promise<SubsystemSmsResult> {
    try {
        const subsystem = input?.subsystem;
        if (!subsystem || !SUBSYSTEMS.has(subsystem))
            return { ok: false, skipped: true, reason: "unknown_subsystem" };

        const hooks = await loadSmsSubsystemHooks();
        if (hooks[subsystem] !== true)
            return { ok: false, skipped: true, reason: "subsystem_disabled" };

        const providerConfig = await loadSmsProviderConfig();
        if (!providerConfig.enabled || !isSmsProviderConfigured(providerConfig))
            return { ok: false, skipped: true, reason: "provider_unavailable" };
        const hubConfig = await loadSmsHubConfig();
        if (!hubConfig.enabled)
            return { ok: false, skipped: true, reason: "hub_disabled" };
        if (!hubConfig.purposes.notification?.enabled)
            return { ok: false, skipped: true, reason: "notification_disabled" };

        const userId = Number(input.userId) || 0;
        let rawMobile = String(input.mobile ?? "").trim();
        if (!rawMobile && userId > 0) {
            const row = await getDb().one("SELECT mobile FROM users WHERE id=$1", userId);
            rawMobile = String(row?.mobile ?? "").trim();
        }
        if (!rawMobile)
            return { ok: false, skipped: true, reason: "missing_phone" };
        const countryCode = hubConfig.defaultCountryCode || providerConfig.defaultCountryCode;
        const parsed = parsePhone(rawMobile, countryCode);
        if (!parsed.ok || !parsed.e164)
            return { ok: false, skipped: true, reason: "invalid_phone" };
        const e164 = parsed.e164;

        const title = cleanText(input.title).slice(0, 200);
        const body = cleanText(input.body).slice(0, hubConfig.maxNotificationLength);
        const notification = hubConfig.purposes.notification;
        const vars: Record<string, string> = {
            title,
            message: body,
            app_name: cleanText(hubConfig.appName),
            code: "",
            ttl_minutes: "",
        };
        const template = cleanText(notification.template);
        let message = template ? renderSafeTemplate(template, vars) : (title ? `[${title}] ${body}` : body);
        message = message.trim().slice(0, hubConfig.maxNotificationLength);
        if (!message)
            return { ok: false, skipped: true, reason: "empty_message" };

        const templateId = notification.templateId ? String(notification.templateId).trim() : "";
        const sender = notification.sender ? String(notification.sender).trim() : "";
        const sensitive = Boolean(input.sensitive);
        const result = await sendUnifiedSms({
            recipients: [e164],
            message,
            ...(templateId ? { templateId } : {}),
            vars,
            ...(sender ? { sender } : {}),
            sensitive,
        });

        const errorText = result.results.find((r) => r.error)?.error || result.error || "";
        const archiveResult = result.ok && result.failed === 0
            ? "_ok_"
            : (errorText || "SMS send failed.");
        void recordSmsArchive({
            post_id: 0,
            post_type: archivePostType(subsystem),
            type: 0,
            reciever: sensitive ? e164 : maskPhone(e164),
            message,
            sender: sender || "sms_hub",
            result: archiveResult,
            sensitive,
        });

        if (result.ok && result.failed === 0)
            return { ok: true };
        if (result.ok)
            return { ok: true, error: redactSecrets(errorText || "Some recipients could not be reached.") };
        return { ok: false, error: redactSecrets(errorText || "SMS send failed.") };
    }
    catch (e: any) {
        const error = redactSecrets(String(e?.message || e || "SMS dispatch failed."));
        console.error("[rayomand:sms-hooks] dispatch failed:", error);
        return { ok: false, error };
    }
}

// Fire-and-forget wrapper so LMS/Ticket/Assembly writes never wait on SMS
// config lookups or provider network calls.
export function notifySubsystemSmsAsync(input: SubsystemSmsInput): void {
    void dispatchSubsystemSms(input).then((res) => {
        if (!res.ok && !res.skipped && res.error)
            console.error("[rayomand:sms-hooks] send failed:", redactSecrets(res.error));
    }).catch((e: any) => {
        console.error("[rayomand:sms-hooks] dispatch failed:", redactSecrets(String(e?.message || e || "unknown error")));
    });
}
