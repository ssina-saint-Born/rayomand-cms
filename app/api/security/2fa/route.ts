import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { verifyPassword } from "@/lib/password";
import { hasPasswordMarker } from "@/lib/access/messages";
import { getMobile } from "@/lib/access/users";
import { getClientDeviceToken, getClientIp, hashClientToken } from "@/lib/access/ip";
import { recordRequestAudit } from "@/lib/security/audit-log";
import { ACTIVE_FACTOR_CONFLICT_MESSAGE, disableTwoFactor, enableSmsTwoFactor, enableTotp, enrollSmsTwoFactor, enrollTotpSecret, generateTotpSecret, requiresSecondFactor, twoFactorStatus, TwoFactorConfigError, TWO_FACTOR_UNAVAILABLE_MESSAGE } from "@/lib/security/two-factor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Logs the internal config error and returns a safe 503 without env hints. */
function configUnavailable(error: unknown): Response {
    console.error("[2fa] configuration error:", error instanceof Error ? error.message : String(error));
    return fail(TWO_FACTOR_UNAVAILABLE_MESSAGE, 503);
}

// The unauthenticated PATCH verification endpoint was removed in Step 2B: it
// was an unthrottled oracle for burning TOTP/recovery codes of any account and
// had zero callers in the repository. Second factors are proven only inside
// the login flows (and via POST /api/auth/2fa/verify for staged SMS login).

/** Current second-factor state for the signed-in account. */
export async function GET() {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const row = (await getDb().one("SELECT password_hash FROM users WHERE id=$1", user.id)) as { password_hash?: string } | undefined;
    // Boolean only — the hash/marker string never leaves the server.
    const hasPassword = hasPasswordMarker(row?.password_hash);
    try {
        return ok({ ...(await twoFactorStatus(user.id)), hasPassword });
    } catch (error) {
        if (error instanceof TwoFactorConfigError) return configUnavailable(error);
        throw error;
    }
}

async function currentClientBinding(): Promise<{ clientHash: string; ipAddress?: string }> {
    const device = await getClientDeviceToken();
    return { clientHash: device ? await hashClientToken(device) : "", ipAddress: (await getClientIp()) || undefined };
}

/** Maps an internal SMS 2FA failure onto an HTTP response, never a bypass. */
function sms2faFailure(result: { code: string; error?: string; retryAfterSeconds?: number }): Response {
    const message = result.error || "SMS second factor is unavailable right now.";
    if (result.code === "cooldown_active" || result.code === "rate_limited") {
        return Response.json(
            { error: message, message_key: message, code: 429, retry_after_seconds: result.retryAfterSeconds },
            {
                status: 429,
                headers: {
                    "cache-control": "no-store",
                    ...(result.retryAfterSeconds ? { "retry-after": String(result.retryAfterSeconds) } : {}),
                },
            },
        );
    }
    if (result.code === "hub_disabled" || result.code === "purpose_disabled") return fail(message, 403);
    if (result.code === "provider_unavailable") return fail(message, 502);
    return fail(message, 400);
}

/**
 * Enrollment and disabling. TOTP enrollment stays gated to accounts that
 * require a second factor; SMS enrollment is an opt-in any signed-in user
 * (staff or customer) may take, bound to a verified-provided E.164 phone.
 */
export async function POST(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);

    const body = await readBody(req);
    const action = String(body.action || "enroll");

    if (action === "disable") {
        // Turning the factor off must be re-proven with the password, so a
        // hijacked session cannot silently remove the second lock. Accounts
        // without a real password (NO_PASSWORD_ mobile-only customers) have no
        // password to re-prove; for them the authenticated session is the proof.
        const row = (await getDb().one("SELECT password_hash FROM users WHERE id=$1", user.id)) as { password_hash: string } | undefined;
        if (hasPasswordMarker(row?.password_hash)) {
            const password = String(body.password || "");
            if (!verifyPassword(password, row!.password_hash)) {
                await recordRequestAudit(req, { event: "permission.denied", ok: false, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { reason: "disable without correct password" } });
                return fail("Password is incorrect.", 400);
            }
        }
        await disableTwoFactor(user.id);
        await recordRequestAudit(req, { event: "settings.changed", ok: true, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { action: "disable" } });
        return ok({ enabled: false });
    }

    const method = String(body.method || "totp");

    if (method === "sms") {
        // Any signed-in user may opt in to SMS 2FA. An already-enabled factor
        // must be disabled first — enrollment never silently replaces it.
        let status: Awaited<ReturnType<typeof twoFactorStatus>>;
        try {
            status = await twoFactorStatus(user.id);
        } catch (error) {
            if (error instanceof TwoFactorConfigError) return configUnavailable(error);
            throw error;
        }
        if (status.enabled) return fail(ACTIVE_FACTOR_CONFLICT_MESSAGE, 409);

        let phone = String(body.phone || "").trim();
        if (!phone) phone = String((await getMobile(user.id)) || "");
        if (!phone) return fail("A mobile number is required for SMS second factor.", 400);

        let result: Awaited<ReturnType<typeof enrollSmsTwoFactor>>;
        try {
            result = await enrollSmsTwoFactor(user.id, phone, await currentClientBinding());
        } catch (error) {
            if (error instanceof TwoFactorConfigError) return configUnavailable(error);
            throw error;
        }
        if (!result.ok) {
            await recordRequestAudit(req, { event: "permission.denied", ok: false, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { reason: `sms enroll failed: ${result.code}` } });
            return sms2faFailure(result);
        }
        await recordRequestAudit(req, { event: "settings.changed", ok: true, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { action: "sms enroll started", masked_phone: result.maskedPhone } });
        return ok({ enabled: false, method: "sms", challenge_token: result.challengeToken, masked_phone: result.maskedPhone, expires_in_seconds: result.expiresInSeconds });
    }

    // TOTP enrollment (default): staff behavior. An already-enabled factor
    // (TOTP or SMS) must be disabled first so a hijacked session cannot wipe
    // active 2FA without password re-proof.
    if (!requiresSecondFactor(user.role)) return fail("This account does not require a second factor.", 400);
    let totpStatus: Awaited<ReturnType<typeof twoFactorStatus>>;
    try {
        totpStatus = await twoFactorStatus(user.id);
    } catch (error) {
        if (error instanceof TwoFactorConfigError) return configUnavailable(error);
        throw error;
    }
    if (totpStatus.enabled) return fail(ACTIVE_FACTOR_CONFLICT_MESSAGE, 409);
    const secret = generateTotpSecret();
    const settings = await getSettings().catch(() => null);
    const issuer = settings?.site_title || "Rayomand CMS";
    let uri: string;
    try {
        uri = await enrollTotpSecret(user.id, secret, issuer, user.username);
    } catch (error) {
        if (error instanceof TwoFactorConfigError) return configUnavailable(error);
        const message = (error as Error).message || "Could not start TOTP enrollment.";
        return fail(message, message === ACTIVE_FACTOR_CONFLICT_MESSAGE ? 409 : 400);
    }
    await recordRequestAudit(req, { event: "settings.changed", ok: true, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { action: "totp enroll started" } });
    return ok({ enabled: false, secret, uri, step: 30, digits: 6 });
}

/** Confirms possession with a live code and turns the factor on. */
export async function PUT(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const body = await readBody(req);
    const code = String(body.code || "").trim();
    if (!code) return fail("A verification code is required.", 400);
    try {
        if (String(body.method || "") === "sms" || body.challenge_token) {
            const challengeToken = String(body.challenge_token || "").trim();
            if (!challengeToken) return fail("A challenge token is required.", 400);
            const { recoveryCodes } = await enableSmsTwoFactor(user.id, challengeToken, code, await currentClientBinding());
            await recordRequestAudit(req, { event: "settings.changed", ok: true, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { action: "sms enabled" } });
            // Shown once: only hashes of the recovery codes are stored.
            return ok({ enabled: true, method: "sms", recovery_codes: recoveryCodes });
        }
        const { recoveryCodes } = await enableTotp(user.id, code);
        await recordRequestAudit(req, { event: "settings.changed", ok: true, actorUserId: user.id, actorUsername: user.username, targetType: "two_factor", targetId: user.id, detail: { action: "totp enabled" } });
        // Shown once: only hashes of the recovery codes are stored.
        return ok({ enabled: true, method: "totp", recovery_codes: recoveryCodes });
    } catch (error) {
        if (error instanceof TwoFactorConfigError) return configUnavailable(error);
        return fail((error as Error).message, 400);
    }
}