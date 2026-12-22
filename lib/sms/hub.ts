import { createHash, randomBytes, randomInt } from "node:crypto";
import { getDb, now, withTransaction } from "../db";
import { hashPassword, verifyPassword } from "../password";
import { currentUser, hasRole } from "../auth";
import { resolveApiTokenRecord } from "../api-tokens";
import { normalizeScopes, scopeAllows } from "../mcp/scopes";
import { jwtDecode, jwtEncode } from "../access/jwt";
import { getClientDeviceToken, getClientIp, hashClientToken } from "../access/ip";
import { Mobile } from "../access/mobile";
import { issuePasswordResetKey } from "../access/users";
import { auditIdentity, recordSecurityEvent } from "../security/audit-log";
import { recordSmsArchive } from "../shop/sms-gateways-registry";
import { maskPhone, parsePhone } from "./phone";
import { MAX_SMS_MESSAGE_LENGTH, sendUnifiedSms } from "./service";
import { isSmsProviderConfigured, loadSmsProviderConfig } from "./config";
import { loadSmsHubConfig, type HubPurpose, type SmsHubConfig } from "./hub-config";

// ---------------------------------------------------------------------------
// Step 2A — Language-Agnostic Unified SMS Hub.
//
// A framework-agnostic HTTP/JSON protocol so any frontend in any language can
// drive OTP and transactional notification flows. Every endpoint answers with
// the same envelope:
//   success: { ok: true,  protocol_version: "1", code, data }
//   error:   { ok: false, protocol_version: "1", code, message_key, error, retry_after_seconds? }
// Codes are stable snake_case so clients localize on their own side. Raw OTP
// codes, provider secrets and unmasked phone numbers never leave this module.
// ---------------------------------------------------------------------------

export const HUB_PROTOCOL_VERSION = "1";

export const HUB_OTP_PURPOSES = ["signup", "login", "password_reset", "phone_verify"] as const;
export type HubOtpPurpose = (typeof HUB_OTP_PURPOSES)[number];

export function isHubOtpPurpose(value: unknown): value is HubOtpPurpose {
    return typeof value === "string" && (HUB_OTP_PURPOSES as readonly string[]).includes(value);
}

const HUB_ERROR_STATUS: Record<string, number> = {
    invalid_request: 400,
    invalid_phone: 400,
    hub_disabled: 403,
    purpose_disabled: 403,
    provider_unavailable: 502,
    rate_limited: 429,
    cooldown_active: 429,
    challenge_invalid: 400,
    challenge_expired: 410,
    too_many_attempts: 429,
    unauthorized: 401,
    forbidden_scope: 403,
    internal_error: 500,
};

const HUB_ERROR_TEXT: Record<string, string> = {
    invalid_request: "The request payload is invalid.",
    invalid_phone: "The phone number is not a valid E.164 number.",
    hub_disabled: "The SMS Hub is disabled.",
    purpose_disabled: "This SMS Hub purpose is disabled.",
    provider_unavailable: "The SMS provider is unavailable or not configured.",
    rate_limited: "Rate limit exceeded. Try again later.",
    cooldown_active: "A code was sent recently. Wait before requesting another.",
    challenge_invalid: "The challenge token or code is invalid.",
    challenge_expired: "The challenge has expired.",
    too_many_attempts: "Too many verification attempts.",
    unauthorized: "Authentication is required.",
    forbidden_scope: "The supplied API token lacks the required scope.",
    internal_error: "An internal error occurred.",
};

export function hubSuccess(code: string, data: Record<string, any> = {}, status = 200): Response {
    return Response.json({ ok: true, protocol_version: HUB_PROTOCOL_VERSION, code, data }, { status });
}

export function hubError(
    code: string,
    options: { error?: string; retryAfterSeconds?: number; data?: Record<string, any>; status?: number } = {},
): Response {
    const status = options.status ?? HUB_ERROR_STATUS[code] ?? 400;
    const body: Record<string, any> = {
        ok: false,
        protocol_version: HUB_PROTOCOL_VERSION,
        code,
        message_key: code,
        error: options.error || HUB_ERROR_TEXT[code] || "Request failed.",
    };
    if (options.retryAfterSeconds !== undefined)
        body.retry_after_seconds = options.retryAfterSeconds;
    if (options.data !== undefined)
        body.data = options.data;
    return Response.json(body, { status });
}

function hubDenial(req: Request, code: string, reason: string): Response {
    const ident = auditIdentity(req);
    void recordSecurityEvent({
        event: "permission.denied",
        ok: false,
        targetType: "sms_hub",
        targetId: new URL(req.url).pathname,
        ip: ident.ip,
        userAgent: ident.userAgent,
        detail: { reason },
    });
    return hubError(code);
}

// --- Template helpers ------------------------------------------------------

export function renderHubTemplate(template: string, vars: Record<string, string>): string {
    return template.replace(/\{(code|app_name|ttl_minutes|title|message)\}/g, (_, key: string) => vars[key] ?? "");
}

// Caller-supplied template variables: bounded key count, safe key names, no
// control characters, and server-reserved keys can never be overwritten.
const HUB_RESERVED_VAR_KEYS = new Set(["code", "app_name", "ttl_minutes", "otp"]);

export function sanitizeHubVars(vars: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!vars || typeof vars !== "object" || Array.isArray(vars))
        return out;
    let count = 0;
    for (const [key, value] of Object.entries(vars as Record<string, unknown>)) {
        if (count >= 20)
            break;
        if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(key))
            continue;
        if (HUB_RESERVED_VAR_KEYS.has(key.toLowerCase()))
            continue;
        let text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
        text = text.replace(/[\x00-\x1F\x7F]/g, " ").slice(0, 200);
        out[key] = text;
        count += 1;
    }
    return out;
}

// --- Caller authorization --------------------------------------------------

interface HubBearerIdentity {
    tokenId: number;
    userId: number;
    clientHash: string;
}

// A supplied Bearer header is authoritative: it must resolve to a live,
// unrevoked, in-scope api_tokens row. There is deliberately no silent
// fallback to the cookie session when an (invalid) Bearer header is present.
async function resolveHubBearer(
    req: Request,
    requiredScope: "sms:otp" | "sms:notify",
): Promise<{ ok: true; identity: HubBearerIdentity } | { ok: false; res: Response }> {
    const raw = req.headers.get("authorization") || "";
    const header = raw.trim();
    // Any Bearer-prefixed header (including a blank "Bearer   ") is
    // authoritative and fails closed instead of falling back to cookies.
    if (!/^Bearer(?:\s|$)/i.test(header))
        return { ok: false, res: hubDenial(req, "unauthorized", "malformed bearer header") };
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match || !match[1].trim())
        return { ok: false, res: hubDenial(req, "unauthorized", "malformed bearer header") };
    const record = await resolveApiTokenRecord(match[1].trim());
    if (!record)
        return { ok: false, res: hubDenial(req, "unauthorized", "unknown or expired bearer token") };
    const scopes = normalizeScopes(record.scopes);
    if (!scopeAllows(scopes, requiredScope) && !scopeAllows(scopes, "sms:write"))
        return { ok: false, res: hubDenial(req, "forbidden_scope", `missing ${requiredScope}`) };
    return {
        ok: true,
        identity: {
            tokenId: Number(record.id),
            userId: Number(record.user_id),
            clientHash: await hashClientToken(`rma-hub:${record.id}`),
        },
    };
}

async function hasBearerHeader(req: Request): Promise<boolean> {
    return /^Bearer(?:\s|$)/i.test((req.headers.get("authorization") || "").trim());
}

async function requireStaffSession(req: Request): Promise<{ ok: true; userId: number } | { ok: false; res: Response }> {
    const user = await currentUser();
    if (!user || !hasRole(user, "editor"))
        return { ok: false, res: hubDenial(req, "unauthorized", user ? "insufficient role for sms hub send" : "unauthenticated") };
    return { ok: true, userId: Number(user.id) };
}

// --- User lookup -----------------------------------------------------------

// Exact canonical E.164 first; Iranian numbers additionally match the legacy
// storage variants (91…, 9891…, 091…) produced by Mobile.possibleFormats(),
// so international and legacy Iranian accounts both resolve.
// Exported for server-side 2FA callers (Step 2B) that resolve a phone to an
// account. Still never reaches a public route: the hub OTP endpoints keep
// HUB_OTP_PURPOSES free of "two_factor".
export async function findHubUser(e164: string): Promise<{ id: number } | null> {
    const cols = "id,username,email,mobile,display_name,role,created_at";
    const row = await getDb().one(`SELECT ${cols} FROM users WHERE mobile=$1 ORDER BY id LIMIT 1`, e164);
    if (row)
        return row;
    if (/^\+989\d{9}$/.test(e164)) {
        const variants = new Mobile(e164).possibleFormats();
        const placeholders = variants.map((_, i) => `$${i + 1}`).join(",");
        const legacy = await getDb().one(
            `SELECT ${cols} FROM users WHERE mobile IN (${placeholders}) ORDER BY id LIMIT 1`,
            ...variants,
        );
        if (legacy)
            return legacy;
    }
    return null;
}

// --- Shared precondition checks --------------------------------------------

async function hubPreconditions(purpose: HubPurpose): Promise<
    { ok: true; hubConfig: SmsHubConfig } | { ok: false; res: Response }
> {
    const hubConfig = await loadSmsHubConfig();
    if (!hubConfig.enabled)
        return { ok: false, res: hubError("hub_disabled") };
    if (!hubConfig.purposes[purpose]?.enabled)
        return { ok: false, res: hubError("purpose_disabled") };
    try {
        const providerConfig = await loadSmsProviderConfig();
        if (!isSmsProviderConfigured(providerConfig))
            return { ok: false, res: hubError("provider_unavailable") };
    }
    catch {
        return { ok: false, res: hubError("provider_unavailable") };
    }
    return { ok: true, hubConfig };
}

// --- OTP issuance -----------------------------------------------------------

export interface HubOtpSendRequest {
    req: Request;
    purpose: string;
    phone: string;
    vars?: unknown;
}

export async function issueHubOtp(input: HubOtpSendRequest): Promise<Response> {
    const { req, purpose } = input;
    if (!isHubOtpPurpose(purpose))
        return hubError("invalid_request", { error: "purpose must be one of signup, login, password_reset, phone_verify." });

    const pre = await hubPreconditions(purpose);
    if (!pre.ok)
        return pre.res;
    const hubConfig = pre.hubConfig;
    const purposeConfig = hubConfig.purposes[purpose];

    let providerCountryCode = "";
    try {
        const providerConfig = await loadSmsProviderConfig();
        providerCountryCode = providerConfig.defaultCountryCode;
    }
    catch { /* hubPreconditions already failed on an unreadable provider */ }

    const parsed = parsePhone(String(input.phone ?? ""), hubConfig.defaultCountryCode || providerCountryCode);
    if (!parsed.ok || !parsed.e164)
        return hubError("invalid_phone");
    const e164 = parsed.e164;

    // Caller identity and challenge binding.
    let clientHash = "";
    const bearer = await hasBearerHeader(req);
    if (bearer) {
        const auth = await resolveHubBearer(req, "sms:otp");
        if (!auth.ok)
            return auth.res;
        clientHash = auth.identity.clientHash;
    }
    else {
        if (purpose === "phone_verify") {
            const user = await currentUser();
            if (!user)
                return hubDenial(req, "unauthorized", "phone_verify requires a signed-in session");
        }
        const device = await getClientDeviceToken();
        if (hubConfig.requireClientTokenForBrowser && !device)
            return hubDenial(req, "unauthorized", "missing access_client device identity");
        clientHash = device ? await hashClientToken(device) : "";
    }

    const scope = `hub:${purpose}`;
    const ip = await getClientIp();

    type Reservation =
        | { kind: "cooldown"; retryAfter: number }
        | { kind: "rate_limited" }
        | { kind: "otp"; otpId: number; code: string; decoy: boolean; masked: string };

    // Advisory locks on (scope, e164) and the client hash serialize concurrent
    // issuances so cooldown and hourly caps cannot be raced around.
    const reservation = await withTransaction(async (): Promise<Reservation> => {
        const db = getDb();
        await db.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `hub-otp:${scope}:${e164}`);
        await db.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `hub-otp-client:${clientHash || "anonymous"}`);

        const latest = await db.one(
            "SELECT created_at, verified_at FROM access_otp WHERE identifier=$1 AND scope=$2 ORDER BY id DESC LIMIT 1",
            e164, scope,
        );
        if (latest && !latest.verified_at) {
            const cooldownMs = hubConfig.otp.resendCooldownSeconds * 1000;
            const elapsed = Date.now() - new Date(latest.created_at).getTime();
            if (elapsed < cooldownMs)
                return { kind: "cooldown", retryAfter: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)) };
        }

        const hourAgo = new Date(Date.now() - 3600000).toISOString();
        const phoneCount = Number((await db.one(
            "SELECT COUNT(*)::int AS c FROM access_otp WHERE identifier=$1 AND scope LIKE 'hub:%' AND created_at>=$2",
            e164, hourAgo,
        )).c);
        if (phoneCount >= hubConfig.otp.perPhonePerHour)
            return { kind: "rate_limited" };
        if (ip) {
            const ipCount = Number((await db.one(
                "SELECT COUNT(*)::int AS c FROM access_otp WHERE ip_address=$1 AND scope LIKE 'hub:%' AND created_at>=$2",
                ip, hourAgo,
            )).c);
            if (ipCount >= hubConfig.otp.perIpPerHour)
                return { kind: "rate_limited" };
        }

        const user = await findHubUser(e164);
        // Anti-enumeration: never reveal whether an account exists. A decoy
        // challenge is signed with the same TTL and shape, but is marked
        // non-resolvable and no SMS is dispatched.
        const needsExistingUser = purpose === "login" || purpose === "password_reset";
        const decoy = hubConfig.antiEnumeration && ((needsExistingUser && !user) || (purpose === "signup" && !!user));

        let otpId = 0;
        let code = "";
        if (!decoy) {
            const length = hubConfig.otp.length;
            code = String(randomInt(0, 10 ** length)).padStart(length, "0");
            const inserted = await db.execute(
                `INSERT INTO access_otp
                    (user_id,identifier,code,ip_address,attempts,type,channels,expires_at,verified_at,created_at,client_hash,scope)
                 VALUES ($1,$2,$3,$4,0,$5,'{"sms":false}',$6,NULL,$7,$8,$9) RETURNING id`,
                user?.id ?? null, e164, hashPassword(code), ip, purpose,
                new Date(Date.now() + hubConfig.otp.ttlSeconds * 1000).toISOString(),
                now(), clientHash, scope,
            );
            otpId = Number(inserted.id);
        }
        return { kind: "otp", otpId, code, decoy, masked: maskPhone(e164) };
    });

    if (reservation.kind === "cooldown")
        return hubError("cooldown_active", { retryAfterSeconds: reservation.retryAfter });
    if (reservation.kind === "rate_limited")
        return hubError("rate_limited", { retryAfterSeconds: 3600 });

    const { otpId, code, decoy, masked } = reservation;

    if (decoy) {
        const challenge_token = await jwtEncode(
            { hub_otp_id: 0, hub_purpose: purpose, hub_scope: scope, hub_decoy: true },
            hubConfig.otp.ttlSeconds,
        );
        return hubSuccess("otp_sent", {
            purpose,
            masked_phone: masked,
            challenge_token,
            expires_in_seconds: hubConfig.otp.ttlSeconds,
        });
    }

    // Render the message outside the transaction; network calls must not hold
    // the advisory locks.
    const vars = sanitizeHubVars(input.vars);
    const template = purposeConfig.template || "کد تایید شما: {code}";
    const message = renderHubTemplate(template, {
        code,
        app_name: hubConfig.appName,
        ttl_minutes: String(Math.max(1, Math.round(hubConfig.otp.ttlSeconds / 60))),
        ...vars,
    });
    if (!message.trim() || message.length > MAX_SMS_MESSAGE_LENGTH) {
        await getDb().execute("DELETE FROM access_otp WHERE id=$1", otpId);
        return hubError("invalid_request", { error: "The rendered SMS message is empty or too long." });
    }

    const sendResult = await sendUnifiedSms({
        recipients: [e164],
        message,
        ...(purposeConfig.templateId ? { templateId: purposeConfig.templateId } : {}),
        vars,
        code,
        ...(purposeConfig.sender ? { sender: purposeConfig.sender } : {}),
        sensitive: true,
    });
    // Step 2C — compact, redacted archive entry for operator visibility:
    // never the raw OTP code, never the full recipient number. Non-blocking:
    // recordSmsArchive() never throws, so an archive failure cannot break OTP.
    void recordSmsArchive({
        post_type: "sms_hub_otp",
        reciever: e164,
        message,
        sender: purposeConfig.sender || "sms_hub",
        result: sendResult.ok ? "_ok_" : (sendResult.error || "SMS send failed."),
        sensitive: true,
    });
    if (!sendResult.ok || sendResult.sent === 0) {
        // A failed delivery must not leave a phantom row that triggers cooldowns.
        await getDb().execute("DELETE FROM access_otp WHERE id=$1", otpId);
        return hubError("provider_unavailable");
    }

    const challenge_token = await jwtEncode(
        { hub_otp_id: otpId, hub_purpose: purpose, hub_scope: scope },
        hubConfig.otp.ttlSeconds,
    );
    return hubSuccess("otp_sent", {
        purpose,
        masked_phone: masked,
        challenge_token,
        expires_in_seconds: hubConfig.otp.ttlSeconds,
    });
}

// --- OTP verification --------------------------------------------------------

export interface HubOtpVerifyRequest {
    req: Request;
    purpose: string;
    challengeToken: string;
    code: string;
}

const VERIFICATION_TOKEN_TTL_SECONDS = 600;

export async function verifyHubOtp(input: HubOtpVerifyRequest): Promise<Response> {
    const { req, purpose } = input;
    if (!isHubOtpPurpose(purpose))
        return hubError("invalid_request", { error: "purpose must be one of signup, login, password_reset, phone_verify." });
    const challengeToken = String(input.challengeToken ?? "").trim();
    const code = String(input.code ?? "").trim();
    if (!challengeToken)
        return hubError("invalid_request", { error: "challenge_token is required." });
    if (!/^\d{6,8}$/.test(code))
        return hubError("invalid_request", { error: "code must contain 6 to 8 digits." });

    const pre = await hubPreconditions(purpose);
    if (!pre.ok)
        return pre.res;
    const hubConfig = pre.hubConfig;
    const scope = `hub:${purpose}`;

    let payload: Record<string, any>;
    try {
        payload = await jwtDecode(challengeToken);
    }
    catch {
        return hubError("challenge_invalid");
    }
    if (payload.hub_decoy === true || payload.hub_purpose !== purpose || payload.hub_scope !== scope)
        return hubError("challenge_invalid");
    const otpId = Number(payload.hub_otp_id);
    if (!Number.isSafeInteger(otpId) || otpId <= 0)
        return hubError("challenge_invalid");

    // The caller identity must match the one the challenge was bound to.
    let clientHash = "";
    let browserOriginated = false;
    if (await hasBearerHeader(req)) {
        const auth = await resolveHubBearer(req, "sms:otp");
        if (!auth.ok)
            return auth.res;
        clientHash = auth.identity.clientHash;
    }
    else {
        browserOriginated = true;
        const device = await getClientDeviceToken();
        if (hubConfig.requireClientTokenForBrowser && !device)
            return hubDenial(req, "unauthorized", "missing access_client device identity");
        clientHash = device ? await hashClientToken(device) : "";
    }

    const db = getDb();
    const row = await db.one("SELECT * FROM access_otp WHERE id=$1", otpId);
    if (!row || row.scope !== scope || row.type !== purpose || row.client_hash !== clientHash)
        return hubError("challenge_invalid");
    if (browserOriginated) {
        const ip = await getClientIp();
        if (row.ip_address && ip && row.ip_address !== ip)
            return hubError("challenge_invalid");
    }
    if (new Date(row.expires_at).getTime() < Date.now())
        return hubError("challenge_expired");
    if (row.verified_at)
        return hubError("challenge_invalid", { error: "This challenge was already verified." });
    if (Number(row.attempts) >= hubConfig.otp.maxAttempts)
        return hubError("too_many_attempts");

    // Atomic attempt accounting: concurrent brute-force guesses all funnel
    // through this single conditional UPDATE.
    const bumped = await db.execute(
        "UPDATE access_otp SET attempts=attempts+1 WHERE id=$1 AND verified_at IS NULL AND attempts<$2 RETURNING id",
        otpId, hubConfig.otp.maxAttempts,
    );
    if (!bumped.changes)
        return hubError("too_many_attempts");

    if (!verifyPassword(code, String(row.code)))
        return hubError("challenge_invalid");

    // Conditional mark so the same challenge can never verify twice in parallel.
    const verified = await db.execute(
        "UPDATE access_otp SET verified_at=$1 WHERE id=$2 AND verified_at IS NULL RETURNING id",
        now(), otpId,
    );
    if (!verified.changes)
        return hubError("challenge_invalid");

    const phone = String(row.identifier);
    const userId = row.user_id ? Number(row.user_id) : null;

    const verification_token = await jwtEncode({
        hub_verified: true,
        hub_purpose: purpose,
        hub_phone: phone,
        ...(userId ? { hub_user_id: userId } : {}),
    }, VERIFICATION_TOKEN_TTL_SECONDS);

    let reset_ticket: { jwt: string; reset_key: string } | undefined;
    if (purpose === "password_reset" && userId) {
        const resetKey = await issuePasswordResetKey(userId);
        reset_ticket = {
            jwt: await jwtEncode({ user_id: userId }, 3600),
            reset_key: resetKey,
        };
    }

    return hubSuccess("otp_verified", {
        verified: true,
        purpose,
        masked_phone: maskPhone(phone),
        verification_token,
        expires_in_seconds: VERIFICATION_TOKEN_TTL_SECONDS,
        ...(reset_ticket ? { reset_ticket } : {}),
    });
}

// --- Transactional notification dispatch ------------------------------------

export interface HubNotificationRequest {
    req: Request;
    to: unknown;
    message?: unknown;
    title?: unknown;
    templateId?: unknown;
    vars?: unknown;
    sender?: unknown;
    sensitive?: unknown;
}

export async function sendHubNotification(input: HubNotificationRequest): Promise<Response> {
    const { req } = input;

    // Scoped Bearer OR an authenticated staff session; anonymous fails closed.
    let actorUserId: number | null = null;
    if (await hasBearerHeader(req)) {
        const auth = await resolveHubBearer(req, "sms:notify");
        if (!auth.ok)
            return auth.res;
        actorUserId = auth.identity.userId;
    }
    else {
        const session = await requireStaffSession(req);
        if (!session.ok)
            return session.res;
        actorUserId = session.userId;
    }

    const pre = await hubPreconditions("notification");
    if (!pre.ok)
        return pre.res;
    const hubConfig = pre.hubConfig;
    const purposeConfig = hubConfig.purposes.notification;

    let providerCountryCode = "";
    try {
        providerCountryCode = (await loadSmsProviderConfig()).defaultCountryCode;
    }
    catch { /* precondition already checked */ }

    const rawList = Array.isArray(input.to) ? input.to : [input.to];
    if (!rawList.length || rawList.some((item) => typeof item !== "string" || !item.trim()))
        return hubError("invalid_request", { error: "to must be a phone number string or an array of such strings." });
    if (rawList.length > hubConfig.maxRecipientsPerBatch)
        return hubError("invalid_request", { error: `A batch may contain at most ${hubConfig.maxRecipientsPerBatch} recipients.` });

    const messageText = String(input.message ?? "").trim();
    if (!messageText)
        return hubError("invalid_request", { error: "message is required." });
    const title = String(input.title ?? "").replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, 120);

    const templateId = String(input.templateId ?? "").trim();
    if (templateId && (templateId.length > 128 || /[\x00-\x1F\x7F]/.test(templateId) || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(templateId)))
        return hubError("invalid_request", { error: "templateId is invalid." });

    const vars = sanitizeHubVars(input.vars);

    let message = messageText;
    if (title)
        message = `[${title}] ${message}`;
    if (!templateId && purposeConfig.template) {
        message = renderHubTemplate(purposeConfig.template, { ...vars, title, message, app_name: hubConfig.appName });
    }
    if (message.length > hubConfig.maxNotificationLength)
        return hubError("invalid_request", { error: `message exceeds ${hubConfig.maxNotificationLength} characters.` });

    const sender = String(input.sender ?? purposeConfig.sender ?? "").trim();
    if (sender.length > 64 || /[\x00-\x1F\x7F]/.test(sender))
        return hubError("invalid_request", { error: "sender is invalid." });

    // Sensitive by default: provider-side logs stay clean unless opted out.
    const sensitive = input.sensitive === undefined ? true : Boolean(input.sensitive);

    const country = hubConfig.defaultCountryCode || providerCountryCode;
    const valid: string[] = [];
    const invalidItems: { mobile: string; ok: false; statusCode: number; error: string }[] = [];
    const seen = new Set<string>();
    for (const raw of rawList) {
        const parsed = parsePhone(String(raw), country);
        if (parsed.ok && parsed.e164) {
            if (!seen.has(parsed.e164)) {
                seen.add(parsed.e164);
                valid.push(parsed.e164);
            }
            continue;
        }
        invalidItems.push({
            mobile: maskPhone(String(raw)),
            ok: false,
            statusCode: 0,
            error: "Invalid recipient phone number.",
        });
    }
    if (!valid.length) {
        return hubError("invalid_phone", {
            error: "No recipient is a valid phone number.",
            data: { sent: 0, failed: invalidItems.length, results: invalidItems },
        });
    }

    const result = await sendUnifiedSms({
        recipients: valid,
        message,
        ...(templateId ? { templateId } : {}),
        vars,
        ...(sender ? { sender } : {}),
        sensitive,
    });

    const invalidCount = invalidItems.length;
    const sent = result.sent;
    const failed = result.failed + invalidCount;

    // Step 2C — compact, redacted archive entry: recipients are masked and the
    // body redacted when sensitive; result errors are secret-redacted by the
    // shared helper. Non-blocking like the OTP/2FA records.
    void recordSmsArchive({
        post_type: "sms_hub_notify",
        reciever: valid.join(","),
        message,
        sender: sender || "sms_hub",
        result: sent > 0 && failed === 0 ? "_ok_" : (result.error || result.results.find((r) => r.error)?.error || "SMS send failed."),
        sensitive,
    });

    const items = [
        ...result.results.map((item) => ({
            mobile: item.mobile,
            ok: item.ok,
            ...(item.ok ? {} : { error: item.error || "Delivery failed." }),
        })),
        ...invalidItems,
    ];
    // Compact audit trail: counts and masked numbers only, never the body.
    void recordSecurityEvent({
        event: "settings.changed",
        actorUserId,
        targetType: "sms_hub_notification",
        targetId: "send",
        ok: sent > 0 && failed === 0,
        detail: { recipients: rawList.length, sent, failed, invalid: invalidCount, sensitive },
    });

    if (sent > 0 && failed === 0)
        return hubSuccess("sms_sent", { sent, failed: 0, results: items });
    if (sent > 0)
        return hubError("partial_failure", {
            error: "Some recipients could not be reached.",
            status: 207,
            data: { sent, failed, results: items },
        });
    return hubError("provider_unavailable", { data: { sent: 0, failed, results: items } });
}

// ---------------------------------------------------------------------------
// Step 2B — internal SMS second-factor challenges.
//
// Server-only helpers for accounts that opted into SMS 2FA. They deliberately
// bypass HUB_OTP_PURPOSES: "two_factor" can never be requested through the
// public /api/sms/hub/otp/* endpoints. Challenges live in the existing tables
// (access_otp rows namespaced under scope "2fa:<kind>" + one hashed row in
// two_factor_challenges) so no schema change is needed and 2FA OTPs can never
// cross-replay against legacy /api/access/* or public hub OTP flows.
// ---------------------------------------------------------------------------

export interface InternalSms2faIssueInput {
    userId: number;
    phone: string;
    kind: "login" | "enroll";
    clientHash?: string;
    ipAddress?: string;
}

export type InternalSms2faFailure = {
    ok: false;
    code: "invalid_request" | "invalid_phone" | "hub_disabled" | "purpose_disabled" | "provider_unavailable" | "cooldown_active" | "rate_limited";
    error?: string;
    retryAfterSeconds?: number;
};

export type InternalSms2faIssueResult =
    | { ok: true; challengeToken: string; maskedPhone: string; expiresInSeconds: number }
    | InternalSms2faFailure;

/**
 * Mints an SMS second-factor challenge. Fails closed when the hub, the
 * two_factor purpose, or the unified provider is unavailable — a login that
 * cannot send its code must never silently downgrade to password-only.
 * The numeric code never leaves this module.
 */
export async function issueInternalSms2faChallenge(input: InternalSms2faIssueInput): Promise<InternalSms2faIssueResult> {
    const { userId, kind } = input;
    const hubConfig = await loadSmsHubConfig();
    if (!hubConfig.enabled)
        return { ok: false, code: "hub_disabled" };
    if (!hubConfig.purposes.two_factor?.enabled)
        return { ok: false, code: "purpose_disabled" };

    let providerCountryCode = "";
    try {
        const providerConfig = await loadSmsProviderConfig();
        if (!isSmsProviderConfigured(providerConfig))
            return { ok: false, code: "provider_unavailable" };
        providerCountryCode = providerConfig.defaultCountryCode;
    }
    catch {
        return { ok: false, code: "provider_unavailable" };
    }

    const parsed = parsePhone(String(input.phone ?? ""), hubConfig.defaultCountryCode || providerCountryCode);
    if (!parsed.ok || !parsed.e164)
        return { ok: false, code: "invalid_phone" };
    const e164 = parsed.e164;

    const scope = `2fa:${kind}`;
    const clientHash = String(input.clientHash ?? "");
    const ip = input.ipAddress ?? null;

    type Reservation =
        | { kind: "cooldown"; retryAfter: number }
        | { kind: "rate_limited" }
        | { kind: "otp"; otpId: number; code: string; challengeToken: string; masked: string; expiresInSeconds: number };

    // Advisory locks on (scope, e164) and the client hash serialize concurrent
    // issuances so cooldown and hourly caps cannot be raced around.
    const reservation = await withTransaction(async (): Promise<Reservation> => {
        const db = getDb();
        await db.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `2fa-otp:${scope}:${e164}`);
        await db.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `2fa-otp-client:${clientHash || "anonymous"}`);

        const latest = await db.one(
            "SELECT created_at, verified_at FROM access_otp WHERE identifier=$1 AND scope=$2 ORDER BY id DESC LIMIT 1",
            e164, scope,
        );
        if (latest && !latest.verified_at) {
            const cooldownMs = hubConfig.otp.resendCooldownSeconds * 1000;
            const elapsed = Date.now() - new Date(latest.created_at).getTime();
            if (elapsed < cooldownMs)
                return { kind: "cooldown", retryAfter: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)) };
        }

        const hourAgo = new Date(Date.now() - 3600000).toISOString();
        const phoneCount = Number((await db.one(
            "SELECT COUNT(*)::int AS c FROM access_otp WHERE identifier=$1 AND scope LIKE '2fa:%' AND created_at>=$2",
            e164, hourAgo,
        )).c);
        if (phoneCount >= hubConfig.otp.perPhonePerHour)
            return { kind: "rate_limited" };
        if (ip) {
            const ipCount = Number((await db.one(
                "SELECT COUNT(*)::int AS c FROM access_otp WHERE ip_address=$1 AND scope LIKE '2fa:%' AND created_at>=$2",
                ip, hourAgo,
            )).c);
            if (ipCount >= hubConfig.otp.perIpPerHour)
                return { kind: "rate_limited" };
        }

        const length = Math.min(8, Math.max(6, Math.trunc(hubConfig.otp.length)));
        const code = String(randomInt(0, 10 ** length)).padStart(length, "0");
        const expiresAt = new Date(Date.now() + hubConfig.otp.ttlSeconds * 1000).toISOString();
        const inserted = await db.execute(
            `INSERT INTO access_otp
                (user_id,identifier,code,ip_address,attempts,type,channels,expires_at,verified_at,created_at,client_hash,scope)
             VALUES ($1,$2,$3,$4,0,'two_factor','{"sms":false}',$5,NULL,$6,$7,$8) RETURNING id`,
            userId, e164, hashPassword(code), ip, expiresAt, now(), clientHash, scope,
        );
        const otpId = Number(inserted.id);

        // The client receives an opaque token; only its SHA-256 hash is stored.
        const challengeToken = randomBytes(32).toString("base64url");
        const challengeHash = createHash("sha256").update(challengeToken).digest("hex");
        // Opportunistic cleanup of this user's expired challenge rows.
        await db.execute("DELETE FROM two_factor_challenges WHERE user_id=$1 AND expires_at<$2", userId, now());
        await db.execute(
            "INSERT INTO two_factor_challenges (challenge,user_id,kind,created_at,expires_at,consumed_at) VALUES ($1,$2,$3,$4,$5,NULL)",
            challengeHash, userId, `sms_${kind}:${otpId}`, now(), expiresAt,
        );
        return { kind: "otp", otpId, code, challengeToken, masked: maskPhone(e164), expiresInSeconds: hubConfig.otp.ttlSeconds };
    });

    if (reservation.kind === "cooldown")
        return { ok: false, code: "cooldown_active", retryAfterSeconds: reservation.retryAfter };
    if (reservation.kind === "rate_limited")
        return { ok: false, code: "rate_limited", retryAfterSeconds: 3600 };

    const purposeConfig = hubConfig.purposes.two_factor;
    const template = purposeConfig.template || "کد تایید شما: {code}";
    const message = renderHubTemplate(template, {
        code: reservation.code,
        app_name: hubConfig.appName,
        ttl_minutes: String(Math.max(1, Math.round(hubConfig.otp.ttlSeconds / 60))),
    });
    if (!message.trim() || message.length > MAX_SMS_MESSAGE_LENGTH) {
        await rollbackFailed2faIssuance(reservation.otpId, kind);
        return { ok: false, code: "invalid_request", error: "The rendered SMS message is empty or too long." };
    }

    const sendResult = await sendUnifiedSms({
        recipients: [e164],
        message,
        ...(purposeConfig.templateId ? { templateId: purposeConfig.templateId } : {}),
        code: reservation.code,
        ...(purposeConfig.sender ? { sender: purposeConfig.sender } : {}),
        sensitive: true,
    });
    // Step 2C — compact, redacted archive entry: never the raw code, never the
    // full recipient number. Non-blocking: archive failures cannot break 2FA.
    void recordSmsArchive({
        post_type: "sms_2fa",
        reciever: e164,
        message,
        sender: purposeConfig.sender || "sms_hub",
        result: sendResult.ok ? "_ok_" : (sendResult.error || "SMS send failed."),
        sensitive: true,
    });
    if (!sendResult.ok || sendResult.sent === 0) {
        // A failed delivery must not leave a phantom row that triggers cooldowns.
        await rollbackFailed2faIssuance(reservation.otpId, kind);
        return { ok: false, code: "provider_unavailable" };
    }

    return { ok: true, challengeToken: reservation.challengeToken, maskedPhone: reservation.masked, expiresInSeconds: reservation.expiresInSeconds };
}

async function rollbackFailed2faIssuance(otpId: number, kind: string): Promise<void> {
    const db = getDb();
    await db.execute("DELETE FROM access_otp WHERE id=$1", otpId);
    await db.execute("DELETE FROM two_factor_challenges WHERE kind=$1", `sms_${kind}:${otpId}`);
}

export interface InternalSms2faVerifyInput {
    challengeToken: string;
    code: string;
    kind: "login" | "enroll";
    userId?: number;
    clientHash?: string;
    ipAddress?: string;
}

export type InternalSms2faVerifyResult =
    | { ok: true; userId: number; phone: string }
    | { ok: false; code: "invalid_request" | "challenge_invalid" | "challenge_expired" | "too_many_attempts"; error?: string };

// Internal sentinel: thrown inside the consume transaction so a conditional
// miss rolls both row updates back instead of committing a partial consume.
class ConsumeConflictError extends Error {}

/**
 * Verifies an SMS second-factor challenge. The linked access_otp row and the
 * two_factor_challenges row are consumed in one transaction, so a challenge
 * can never be replayed concurrently or twice.
 */
export async function verifyInternalSms2faChallenge(input: InternalSms2faVerifyInput): Promise<InternalSms2faVerifyResult> {
    const { kind } = input;
    const challengeToken = String(input.challengeToken ?? "").trim();
    const code = String(input.code ?? "").trim();
    if (!challengeToken)
        return { ok: false, code: "challenge_invalid", error: "challenge_token is required." };
    if (!/^\d{6,8}$/.test(code))
        return { ok: false, code: "challenge_invalid", error: "code must contain 6 to 8 digits." };

    const challengeHash = createHash("sha256").update(challengeToken).digest("hex");
    const db = getDb();
    const challenge = await db.one(
        "SELECT challenge,user_id,kind,expires_at,consumed_at FROM two_factor_challenges WHERE challenge=$1 AND kind LIKE $2",
        challengeHash, `sms_${kind}:%`,
    ) as { challenge: string; user_id: number; kind: string; expires_at: string; consumed_at: string | null } | undefined;
    if (!challenge)
        return { ok: false, code: "challenge_invalid" };
    if (challenge.consumed_at)
        return { ok: false, code: "challenge_invalid", error: "This challenge was already used." };
    if (new Date(challenge.expires_at).getTime() < Date.now())
        return { ok: false, code: "challenge_expired" };

    const challengeUserId = Number(challenge.user_id);
    if (input.userId !== undefined && challengeUserId !== Number(input.userId))
        return { ok: false, code: "challenge_invalid" };
    const otpId = Number(String(challenge.kind).split(":")[1]);
    if (!Number.isSafeInteger(otpId) || otpId <= 0)
        return { ok: false, code: "challenge_invalid" };

    const scope = `2fa:${kind}`;
    const row = await db.one("SELECT * FROM access_otp WHERE id=$1", otpId) as Record<string, any> | undefined;
    if (!row || row.scope !== scope || row.type !== "two_factor" || Number(row.user_id) !== challengeUserId)
        return { ok: false, code: "challenge_invalid" };
    if (row.verified_at)
        return { ok: false, code: "challenge_invalid", error: "This challenge was already verified." };
    if (new Date(row.expires_at).getTime() < Date.now())
        return { ok: false, code: "challenge_expired" };
    // Bindings established at issue time are re-checked fail-closed: a stored
    // non-empty client hash / IP requires the caller to supply the same value.
    if (row.client_hash) {
        if (input.clientHash === undefined || String(row.client_hash) !== String(input.clientHash))
            return { ok: false, code: "challenge_invalid", error: "Caller identity mismatch." };
    }
    if (row.ip_address) {
        if (input.ipAddress === undefined || String(row.ip_address) !== String(input.ipAddress))
            return { ok: false, code: "challenge_invalid", error: "Caller address mismatch." };
    }

    const hubConfig = await loadSmsHubConfig();
    // Atomic attempt accounting: concurrent brute-force guesses all funnel
    // through this single conditional UPDATE.
    const bumped = await db.execute(
        "UPDATE access_otp SET attempts=attempts+1 WHERE id=$1 AND verified_at IS NULL AND attempts<$2 RETURNING id",
        otpId, hubConfig.otp.maxAttempts,
    );
    if (!bumped.changes)
        return { ok: false, code: "too_many_attempts" };

    if (!verifyPassword(code, String(row.code)))
        return { ok: false, code: "challenge_invalid" };

    // Consume both rows atomically: throw on any conditional miss so the
    // transaction rolls back and neither row changes.
    try {
        await withTransaction(async () => {
            const tx = getDb();
            const otp = await tx.execute("UPDATE access_otp SET verified_at=$1 WHERE id=$2 AND verified_at IS NULL RETURNING id", now(), otpId);
            if (!otp.changes)
                throw new ConsumeConflictError();
            const ch = await tx.execute("UPDATE two_factor_challenges SET consumed_at=$1 WHERE challenge=$2 AND consumed_at IS NULL RETURNING challenge", now(), challengeHash);
            if (!ch.changes)
                throw new ConsumeConflictError();
        });
    }
    catch (e) {
        if (e instanceof ConsumeConflictError)
            return { ok: false, code: "challenge_invalid" };
        throw e;
    }

    return { ok: true, userId: challengeUserId, phone: String(row.identifier) };
}