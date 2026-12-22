import { getDb } from "../db";
import { normalizeCountryCode } from "./phone";
import { MAX_SMS_MESSAGE_LENGTH } from "./service";

// Policy configuration for the language-agnostic SMS Hub (Step 2A). Stored in
// the existing `options` table under a dedicated key, validated fail-closed
// with safe defaults so an existing deployment stays untouched until an
// operator explicitly opts in.

export const SMS_HUB_OPTION_KEY = "sms_hub_config";

export const HUB_PURPOSES = ["signup", "login", "password_reset", "phone_verify", "two_factor", "notification"] as const;
export type HubPurpose = (typeof HUB_PURPOSES)[number];

export interface HubOtpConfig {
    length: number;
    ttlSeconds: number;
    maxAttempts: number;
    resendCooldownSeconds: number;
    perPhonePerHour: number;
    perIpPerHour: number;
}

export interface HubPurposeConfig {
    enabled: boolean;
    template: string;
    templateId: string;
    sender: string;
}

export interface SmsHubConfig {
    enabled: boolean;
    defaultCountryCode: string;
    appName: string;
    antiEnumeration: boolean;
    requireClientTokenForBrowser: boolean;
    otp: HubOtpConfig;
    purposes: Record<HubPurpose, HubPurposeConfig>;
    maxNotificationLength: number;
    maxRecipientsPerBatch: number;
}

// Only these placeholders may appear in a hub template. Anything else is a
// validation error, so a template can never execute or leak anything.
export const HUB_TEMPLATE_PLACEHOLDERS = new Set(["code", "app_name", "ttl_minutes", "title", "message"]);

// Control characters other than \n and \t are never allowed in stored text.
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function clampInt(raw: unknown, min: number, max: number, fallback: number): number | string {
    if (raw === undefined || raw === null || raw === "")
        return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n))
        return `must be a number between ${min} and ${max}.`;
    return Math.min(max, Math.max(min, Math.trunc(n)));
}

function boolField(raw: unknown, fallback: boolean): boolean | string {
    if (raw === undefined || raw === null)
        return fallback;
    return typeof raw === "boolean" ? raw : "must be a boolean.";
}

function cleanText(raw: unknown, maxLen: number, label: string): { ok: true; value: string } | { ok: false; error: string } {
    if (raw === undefined || raw === null)
        return { ok: true, value: "" };
    if (typeof raw !== "string")
        return { ok: false, error: `${label} must be a string.` };
    if (raw.length > maxLen)
        return { ok: false, error: `${label} is too long (max ${maxLen} characters).` };
    // Strip control characters and carriage returns; newlines stay allowed.
    return { ok: true, value: raw.replace(CONTROL_CHARS, "").replace(/\r/g, "").trim() };
}

function validateTemplateText(value: string, label: string): string | null {
    if (value.length > 1000)
        return `${label} is too long (max 1000 characters).`;
    const matches = value.match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) || [];
    for (const m of matches) {
        const name = m.slice(1, -1);
        if (!HUB_TEMPLATE_PLACEHOLDERS.has(name))
            return `${label} contains unknown placeholder ${m}. Allowed: {code}, {app_name}, {ttl_minutes}, {title}, {message}.`;
    }
    return null;
}

function defaultPurposeTemplate(purpose: HubPurpose): string {
    if (purpose === "notification")
        return "";
    return "کد تایید شما: {code}";
}

export function defaultSmsHubConfig(): SmsHubConfig {
    const purposes = {} as Record<HubPurpose, HubPurposeConfig>;
    for (const p of HUB_PURPOSES) {
        purposes[p] = { enabled: false, template: defaultPurposeTemplate(p), templateId: "", sender: "" };
    }
    return {
        enabled: false,
        defaultCountryCode: "",
        appName: "",
        antiEnumeration: true,
        requireClientTokenForBrowser: true,
        otp: {
            length: 6,
            ttlSeconds: 180,
            maxAttempts: 5,
            resendCooldownSeconds: 60,
            perPhonePerHour: 5,
            perIpPerHour: 10,
        },
        purposes,
        maxNotificationLength: 640,
        maxRecipientsPerBatch: 20,
    };
}

export function parseSmsHubConfig(input: unknown): { ok: true; config: SmsHubConfig } | { ok: false; error: string } {
    if (!input || typeof input !== "object" || Array.isArray(input))
        return { ok: false, error: "Configuration payload must be an object." };
    const raw = input as Record<string, any>;
    const base = defaultSmsHubConfig();

    const enabled = boolField(raw.enabled, base.enabled);
    if (typeof enabled === "string")
        return { ok: false, error: `enabled ${enabled}` };

    let defaultCountryCode = "";
    const rawCc = raw.defaultCountryCode === undefined || raw.defaultCountryCode === null ? "" : String(raw.defaultCountryCode).trim();
    if (rawCc) {
        const cc = normalizeCountryCode(rawCc);
        if (!cc)
            return { ok: false, error: "defaultCountryCode must be a valid E.164 country code such as +98." };
        defaultCountryCode = `+${cc}`;
    }

    const appNameRes = cleanText(raw.appName, 64, "appName");
    if (!appNameRes.ok)
        return { ok: false, error: appNameRes.error };
    const appName = appNameRes.value;

    const antiEnumeration = boolField(raw.antiEnumeration, base.antiEnumeration);
    if (typeof antiEnumeration === "string")
        return { ok: false, error: `antiEnumeration ${antiEnumeration}` };

    const requireClientTokenForBrowser = boolField(raw.requireClientTokenForBrowser, base.requireClientTokenForBrowser);
    if (typeof requireClientTokenForBrowser === "string")
        return { ok: false, error: `requireClientTokenForBrowser ${requireClientTokenForBrowser}` };

    const rawOtp = raw.otp === undefined || raw.otp === null ? {} : raw.otp;
    if (typeof rawOtp !== "object" || Array.isArray(rawOtp))
        return { ok: false, error: "otp must be an object." };
    const otp = { ...base.otp };
    const otpBounds: Record<keyof HubOtpConfig, [number, number]> = {
        length: [6, 8],
        ttlSeconds: [60, 600],
        maxAttempts: [3, 10],
        resendCooldownSeconds: [30, 300],
        perPhonePerHour: [1, 20],
        perIpPerHour: [1, 50],
    };
    for (const key of Object.keys(otpBounds) as (keyof HubOtpConfig)[]) {
        const value = clampInt(rawOtp[key], otpBounds[key][0], otpBounds[key][1], otp[key]);
        if (typeof value === "string")
            return { ok: false, error: `otp.${key} ${value}` };
        otp[key] = value;
    }

    const rawPurposes = raw.purposes === undefined || raw.purposes === null ? {} : raw.purposes;
    if (typeof rawPurposes !== "object" || Array.isArray(rawPurposes))
        return { ok: false, error: "purposes must be an object." };
    for (const key of Object.keys(rawPurposes)) {
        if (!HUB_PURPOSES.includes(key as HubPurpose))
            return { ok: false, error: `Unknown purpose "${key}".` };
    }
    const purposes = { ...base.purposes };
    for (const purpose of HUB_PURPOSES) {
        const entry = (rawPurposes as Record<string, any>)[purpose];
        if (entry === undefined || entry === null)
            continue;
        if (typeof entry !== "object" || Array.isArray(entry))
            return { ok: false, error: `purposes.${purpose} must be an object.` };
        const enabledValue = boolField(entry.enabled, false);
        if (typeof enabledValue === "string")
            return { ok: false, error: `purposes.${purpose}.enabled ${enabledValue}` };
        const templateRes = cleanText(entry.template, 1000, `purposes.${purpose}.template`);
        if (!templateRes.ok)
            return { ok: false, error: templateRes.error };
        const template = templateRes.value;
        const tplErr = validateTemplateText(template, `purposes.${purpose}.template`);
        if (tplErr)
            return { ok: false, error: tplErr };
        const templateId = entry.templateId === undefined || entry.templateId === null ? "" : String(entry.templateId).trim();
        if (templateId && (templateId.length > 128 || CONTROL_CHARS.test(templateId) || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(templateId)))
            return { ok: false, error: `purposes.${purpose}.templateId is invalid.` };
        const sender = entry.sender === undefined || entry.sender === null ? "" : String(entry.sender).trim();
        if (sender.length > 64 || CONTROL_CHARS.test(sender) || /\r/.test(sender))
            return { ok: false, error: `purposes.${purpose}.sender is invalid.` };
        purposes[purpose] = { enabled: enabledValue, template, templateId, sender };
    }

    const maxNotificationLength = clampInt(raw.maxNotificationLength, 1, MAX_SMS_MESSAGE_LENGTH, base.maxNotificationLength);
    if (typeof maxNotificationLength === "string")
        return { ok: false, error: `maxNotificationLength ${maxNotificationLength}` };

    const maxRecipientsPerBatch = clampInt(raw.maxRecipientsPerBatch, 1, 100, base.maxRecipientsPerBatch);
    if (typeof maxRecipientsPerBatch === "string")
        return { ok: false, error: `maxRecipientsPerBatch ${maxRecipientsPerBatch}` };

    return {
        ok: true,
        config: {
            enabled,
            defaultCountryCode,
            appName,
            antiEnumeration,
            requireClientTokenForBrowser,
            otp,
            purposes,
            maxNotificationLength,
            maxRecipientsPerBatch,
        },
    };
}

// Load the hub policy from the options table. A missing row, unreadable JSON
// or an invalid stored payload all fall back to the disabled default, so a
// corrupt row can never accidentally switch the hub on (fail closed).
export async function loadSmsHubConfig(): Promise<SmsHubConfig> {
    let row: { value?: string } | undefined;
    try {
        row = await getDb().one("SELECT value FROM options WHERE name=$1", SMS_HUB_OPTION_KEY);
    }
    catch {
        return defaultSmsHubConfig();
    }
    if (!row?.value)
        return defaultSmsHubConfig();
    let parsed: unknown;
    try {
        parsed = JSON.parse(String(row.value));
    }
    catch {
        return defaultSmsHubConfig();
    }
    const res = parseSmsHubConfig(parsed);
    return res.ok ? res.config : defaultSmsHubConfig();
}

// Validate and persist. Returns the normalized config on success.
export async function saveSmsHubConfig(input: unknown): Promise<{ ok: true; config: SmsHubConfig } | { ok: false; error: string }> {
    const res = parseSmsHubConfig(input);
    if (!res.ok)
        return res;
    await getDb().execute(
        "INSERT INTO options (name,value) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value",
        SMS_HUB_OPTION_KEY,
        JSON.stringify(res.config),
    );
    return { ok: true, config: res.config };
}