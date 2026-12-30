import { authenticate, createSession, setSessionCookie } from "@/lib/auth";
import { ok, fail, readBody } from "@/lib/api";
import { getSmsTwoFactorPhone, twoFactorStatus, verifySecondFactor, TwoFactorConfigError, TWO_FACTOR_UNAVAILABLE_MESSAGE } from "@/lib/security/two-factor";
import { issueInternalSms2faChallenge } from "@/lib/sms/hub";
import { getClientDeviceToken, getClientIp, hashClientToken } from "@/lib/access/ip";
import { toEnglishDigits } from "@/lib/access/number";
import { recordRequestAudit } from "@/lib/security/audit-log";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 401 body that tells the client a second factor is still missing. */
function secondFactorRequired(
    method: "totp" | "sms",
    challenge?: { challengeToken: string; maskedPhone: string; expiresInSeconds: number },
): Response {
    const payload: Record<string, any> = {
        error: method === "sms" ? "A verification code was sent to your phone." : "Your second factor code is required.",
        message_key: method === "sms" ? "A verification code was sent to your phone." : "Your second factor code is required.",
        requires_second_factor: true,
        method,
    };
    if (challenge) {
        payload.challenge_token = challenge.challengeToken;
        payload.masked_phone = challenge.maskedPhone;
        payload.expires_in_seconds = challenge.expiresInSeconds;
    }
    return Response.json(payload, { status: 401, headers: { "cache-control": "no-store" } });
}

/** Propagates hub/provider failures as failures — 2FA is never bypassed. */
function smsChallengeFailure(result: { code: string; error?: string; retryAfterSeconds?: number }): Response {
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
    if (result.code === "provider_unavailable") return fail(message, 502);
    if (result.code === "hub_disabled" || result.code === "purpose_disabled") return fail(message, 503);
    return fail(message, 400);
}

export async function POST(req: Request) {
    const body = await readBody(req);
    const { username, password } = body;
    if (!username || !password)
        return fail("Username and password are required");
    const user = (await authenticate(String(username), String(password)));
    if (!user)
        return fail("Invalid username or password", 401);

    // Priority 8 (Step 2B) — every account that opted into a second factor,
    // staff or customer, must clear it before a session cookie is issued.
    try {
        const status = await twoFactorStatus(user.id);
        if (status.enabled) {
            const submitted = toEnglishDigits(String(body.second_factor ?? "")).trim();
            const auditFailure = (reason: string) => recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: user.id, actorUsername: user.username, detail: { method: "password", reason } });

            if (status.method === "sms") {
                const isRecovery = !!submitted && (submitted.includes("-") || submitted.length > 12);
                if (isRecovery) {
                    // Recovery codes work in a single shot for both methods.
                    if (!(await verifySecondFactor(user.id, submitted))) {
                        await auditFailure("second factor rejected");
                        return secondFactorRequired("sms");
                    }
                } else {
                    const phone = await getSmsTwoFactorPhone(user.id);
                    if (!phone) {
                        // Enabled but unsealed/misconfigured: fail closed, never bypass.
                        await auditFailure("sms second factor misconfigured");
                        return fail("Second factor setup is incomplete. Contact the site owner.", 500);
                    }
                    const device = await getClientDeviceToken();
                    const result = await issueInternalSms2faChallenge({
                        userId: user.id,
                        phone,
                        kind: "login",
                        clientHash: device ? await hashClientToken(device) : "",
                        ipAddress: (await getClientIp()) || undefined,
                    });
                    if (!result.ok) {
                        await auditFailure(`sms challenge failed: ${result.code}`);
                        return smsChallengeFailure(result);
                    }
                    return secondFactorRequired("sms", result);
                }
            } else {
                if (!submitted) {
                    await auditFailure("second factor missing");
                    return secondFactorRequired("totp");
                }
                if (!(await verifySecondFactor(user.id, submitted))) {
                    await auditFailure("second factor rejected");
                    return secondFactorRequired("totp");
                }
            }
        }
    } catch (error) {
        if (!(error instanceof TwoFactorConfigError)) throw error;
        console.error("[2fa] configuration error:", error instanceof Error ? error.message : String(error));
        await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: user.id, actorUsername: user.username, detail: { method: "password", reason: "two_factor_misconfigured" } });
        return fail(TWO_FACTOR_UNAVAILABLE_MESSAGE, 503);
    }

    const token = (await createSession(user.id));
    setSessionCookie(token);
    return ok({ user });
}