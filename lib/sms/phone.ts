import { toEnglishDigits } from "../access/number";

export type RecipientFormat = "e164_plus" | "e164_digits" | "double_zero" | "local_zero";

export type PhoneErrorCode = "empty" | "invalid_characters" | "invalid_length" | "ambiguous_local" | "unsupported_format";

export interface PhoneParseResult {
    ok: boolean;
    e164?: string;
    error?: string;
    code?: PhoneErrorCode;
}

// ITU-T E.164: country code + national number, 7..15 digits, first digit nonzero.
const E164_DIGITS_MIN = 7;
const E164_DIGITS_MAX = 15;

// Normalize a default country code like "+98", "98", "0098" to bare digits.
export function normalizeCountryCode(input?: string | null): string {
    const raw = toEnglishDigits(String(input ?? "")).replace(/[\s()-]/g, "");
    if (!raw)
        return "";
    const stripped = raw.startsWith("+") ? raw.slice(1) : raw.startsWith("00") ? raw.slice(2) : raw;
    if (!/^[1-9]\d{0,2}$/.test(stripped))
        return "";
    return stripped;
}

function cleanInput(input: string): { cleaned: string; bad: boolean } {
    const english = toEnglishDigits(String(input ?? "")).trim();
    // Allow spaces, dots, parentheses and dashes as visual separators; reject
    // letters, control characters and anything else.
    const stripped = english.replace(/[\s().-]/g, "");
    if (/[^0-9+]/.test(stripped))
        return { cleaned: "", bad: true };
    if ((stripped.match(/\+/g) || []).length > 1 || (stripped.includes("+") && !stripped.startsWith("+")))
        return { cleaned: "", bad: true };
    return { cleaned: stripped, bad: false };
}

function validE164Digits(digits: string): boolean {
    return /^[1-9]\d{6,14}$/.test(digits);
}

// Parse a raw phone string into canonical E.164 (+<country><subscriber>).
export function normalizePhone(input: string, defaultCountryCode?: string | null): string | null {
    const res = parsePhone(input, defaultCountryCode);
    return res.ok ? res.e164! : null;
}

export function parsePhone(input: string, defaultCountryCode?: string | null): PhoneParseResult {
    const raw = String(input ?? "").trim();
    if (!raw)
        return { ok: false, code: "empty", error: "Phone number is empty." };
    const { cleaned, bad } = cleanInput(raw);
    if (bad || !cleaned)
        return { ok: false, code: "invalid_characters", error: "Phone number contains invalid characters." };

    const defaultCc = normalizeCountryCode(defaultCountryCode);

    if (cleaned.startsWith("+")) {
        const digits = cleaned.slice(1);
        if (!validE164Digits(digits))
            return { ok: false, code: "invalid_length", error: "Phone number is not a valid E.164 number." };
        return { ok: true, e164: `+${digits}` };
    }

    if (cleaned.startsWith("00")) {
        const digits = cleaned.slice(2);
        if (!validE164Digits(digits))
            return { ok: false, code: "invalid_length", error: "Phone number is not a valid E.164 number." };
        return { ok: true, e164: `+${digits}` };
    }

    // Iranian national forms: 09xxxxxxxxx, 989xxxxxxxxx, 9xxxxxxxxx.
    if (/^09\d{9}$/.test(cleaned))
        return { ok: true, e164: `+98${cleaned.slice(1)}` };
    if (/^989\d{9}$/.test(cleaned))
        return { ok: true, e164: `+${cleaned}` };
    if (/^9\d{9}$/.test(cleaned) && (!defaultCc || defaultCc === "98"))
        return { ok: true, e164: `+98${cleaned}` };

    if (!/^\d+$/.test(cleaned))
        return { ok: false, code: "invalid_characters", error: "Phone number contains invalid characters." };

    // National trunk prefix ("0...") needs a configured default country code.
    if (cleaned.startsWith("0")) {
        if (!defaultCc)
            return { ok: false, code: "ambiguous_local", error: "Local phone number requires a default country code." };
        const national = cleaned.slice(1);
        const full = defaultCc + national;
        if (!validE164Digits(full))
            return { ok: false, code: "invalid_length", error: "Phone number length is invalid." };
        if (defaultCc === "98" && !/^989\d{9}$/.test(full))
            return { ok: false, code: "invalid_length", error: "Iranian mobile numbers must start with 9." };
        return { ok: true, e164: `+${full}` };
    }

    // A bare national number of 7..15 digits is only accepted with a default
    // country code; otherwise it is ambiguous (could be any country).
    if (!defaultCc) {
        if (validE164Digits(cleaned))
            return { ok: false, code: "ambiguous_local", error: "Local phone number requires a default country code." };
        return { ok: false, code: "invalid_length", error: "Phone number length is invalid." };
    }
    const full = defaultCc + cleaned;
    if (!validE164Digits(full))
        return { ok: false, code: "invalid_length", error: "Phone number length is invalid." };
    return { ok: true, e164: `+${full}` };
}

// Format a canonical E.164 number into the wire representation a provider wants.
export function formatPhoneForProvider(
    e164: string,
    format: RecipientFormat,
    defaultCountryCode?: string | null,
): string | null {
    const normalized = normalizePhone(e164, defaultCountryCode);
    if (!normalized)
        return null;
    const digits = normalized.slice(1);
    switch (format) {
        case "e164_plus":
            return normalized;
        case "e164_digits":
            return digits;
        case "double_zero":
            return `00${digits}`;
        case "local_zero": {
            const cc = normalizeCountryCode(defaultCountryCode);
            if (!cc || !digits.startsWith(cc))
                return null;
            return `0${digits.slice(cc.length)}`;
        }
        default:
            return null;
    }
}

// Safe display form for logs and API responses: never returns the full number.
export function maskPhone(input: string): string {
    const raw = toEnglishDigits(String(input ?? "")).trim();
    if (!raw)
        return "";
    if (raw.length <= 6)
        return raw.slice(0, 1) + "*".repeat(Math.max(1, raw.length - 2)) + raw.slice(-1);
    return raw.slice(0, 4) + "***" + raw.slice(-3);
}

export function isValidRecipientFormat(value: unknown): value is RecipientFormat {
    return value === "e164_plus" || value === "e164_digits" || value === "double_zero" || value === "local_zero";
}
