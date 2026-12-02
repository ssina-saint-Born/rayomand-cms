import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getDb, now } from "../db";
import { getAccessOption } from "./settings";

export interface TelegramUser {
    id: number;
    username: string;
    first_name: string;
    last_name: string;
    photo_url: string;
    auth_date: number;
    payload_hash: string;
}

const MAX_AGE_SECONDS = 24 * 60 * 60;

export const TELEGRAM_ERRORS = {
    INVALID: { message_key: "TELEGRAM_INVALID", message: "Invalid Telegram authentication data.", status: 401 },
    EXPIRED: { message_key: "TELEGRAM_EXPIRED", message: "Telegram authentication data has expired.", status: 401 },
    NOT_CONFIGURED: { message_key: "TELEGRAM_NOT_CONFIGURED", message: "Telegram login is not configured.", status: 503 },
    ALREADY_LINKED: { message_key: "TELEGRAM_ALREADY_LINKED", message: "This Telegram account is linked to another user.", status: 409 },
    REPLAY: { message_key: "TELEGRAM_REPLAY", message: "This Telegram authentication payload has already been used.", status: 409 },
    NOT_FOUND: { message_key: "TELEGRAM_NOT_FOUND", message: "No Telegram account is linked.", status: 404 },
    LOGIN_METHOD_REQUIRED: { message_key: "TELEGRAM_LOGIN_METHOD_REQUIRED", message: "Add an email or password before unlinking Telegram.", status: 409 },
} as const;

export type TelegramErrorCode = keyof typeof TELEGRAM_ERRORS;

export function telegramError(code: TelegramErrorCode): Error & { status: number; message_key: string } {
    const value = TELEGRAM_ERRORS[code];
    return Object.assign(new Error(value.message), { status: value.status, message_key: value.message_key });
}

export function validateInitData(initData: string, botToken: string): TelegramUser {
    if (!initData || !botToken) throw telegramError("INVALID");
    const params = new URLSearchParams(initData);
    const keys = new Set<string>();
    for (const key of params.keys()) {
        if (keys.has(key)) throw telegramError("INVALID");
        keys.add(key);
    }
    const receivedHash = params.get("hash");
    if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) throw telegramError("INVALID");
    params.delete("hash");
    const dataCheckString = Array.from(params.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${value}`)
        .join("\n");
    const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
    const expected = createHmac("sha256", secret).update(dataCheckString).digest("hex");
    const left = Buffer.from(receivedHash, "hex");
    const right = Buffer.from(expected, "hex");
    if (left.length !== right.length || !timingSafeEqual(left, right)) throw telegramError("INVALID");
    const authDate = Number(params.get("auth_date") || 0);
    if (!Number.isSafeInteger(authDate) || authDate <= 0 || Date.now() / 1000 - authDate > MAX_AGE_SECONDS || authDate > Date.now() / 1000 + 300) {
        throw telegramError("EXPIRED");
    }
    let raw: any;
    try { raw = JSON.parse(params.get("user") || "{}"); }
    catch { throw telegramError("INVALID"); }
    if (!raw || Array.isArray(raw) || !Number.isSafeInteger(Number(raw.id)) || Number(raw.id) <= 0) throw telegramError("INVALID");
    return {
        id: Number(raw.id),
        username: String(raw.username || ""),
        first_name: String(raw.first_name || ""),
        last_name: String(raw.last_name || ""),
        photo_url: String(raw.photo_url || ""),
        auth_date: authDate,
        payload_hash: createHash("sha256").update(dataCheckString).digest("hex"),
    };
}

export async function consumeTelegramInitData(telegram: TelegramUser, purpose: "login" | "link", userId?: number): Promise<void> {
    const db = getDb();
    await db.execute("DELETE FROM telegram_init_replays WHERE expires_at<=now()");
    const consumed = await db.execute(
        "INSERT INTO telegram_init_replays (payload_hash,telegram_id,user_id,purpose,expires_at,created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (payload_hash) DO NOTHING RETURNING payload_hash",
        telegram.payload_hash, String(telegram.id), userId ?? null, purpose,
        new Date((telegram.auth_date + MAX_AGE_SECONDS) * 1000).toISOString(), now(),
    );
    if (!consumed.changes) throw telegramError("REPLAY");
}

export async function validateTelegramInitData(initData: string): Promise<TelegramUser> {
    const enabled = !!await getAccessOption("messengers.telegram_login_enabled", false);
    const token = String(await getAccessOption("messengers.telegram_bot_token", "") || "").trim();
    if (!enabled || !token) throw telegramError("NOT_CONFIGURED");
    return validateInitData(initData, token);
}
