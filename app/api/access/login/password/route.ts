import { readBody } from "@/lib/api";
import { setSessionCookie } from "@/lib/auth";
import { recordRequestAudit } from "@/lib/security/audit-log";
import { getSmsTwoFactorPhone, twoFactorStatus, verifySecondFactor, TwoFactorConfigError } from "@/lib/security/two-factor";
import { issueInternalSms2faChallenge } from "@/lib/sms/hub";
import { getClientDeviceToken, getClientIp, hashClientToken } from "@/lib/access/ip";
import { toEnglishDigits } from "@/lib/access/number";
import { guardAnonymous, accessOk, accessFail } from "@/lib/access/api";
import { Identifier } from "@/lib/access/identifier";
import { isBlocked } from "@/lib/access/firewall";
import { matchIdentifier, getWithHashById, loginUser } from "@/lib/access/users";
import { hasPasswordMarker } from "@/lib/access/messages";
import { verifyPassword } from "@/lib/password";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Propagates hub/provider failures as failures — 2FA is never bypassed. */
function smsChallengeFailure(result: { code: string; error?: string; retryAfterSeconds?: number }): Response {
    const status = result.code === "cooldown_active" || result.code === "rate_limited"
        ? 429
        : result.code === "provider_unavailable" ? 502
            : result.code === "hub_disabled" || result.code === "purpose_disabled" ? 503
                : 400;
    const body: Record<string, any> = {
        success: false,
        message: "ارسال کد تایید پیامکی ممکن نیست.",
        message_key: "ارسال کد تایید پیامکی ممکن نیست.",
        data: { reason: result.code },
        code: status,
    };
    if (result.retryAfterSeconds !== undefined)
        body.retry_after_seconds = result.retryAfterSeconds;
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
    const denied = await guardAnonymous(req);
    if (denied)
        return denied;

    const body = await readBody(req);
    const identifier = new Identifier(String(body.identifier ?? ""));
    const password = String(body.password ?? "");

    if (!identifier.isValid())
        return accessFail("ایمیل یا تلفن همراه معتبر نمی‌باشد.");
    if (!password)
        return accessFail("لطفا رمز عبور خود را وارد نمایید.");
    if (await isBlocked(identifier.getValue()))
        return accessFail("ایمیل یا تلفن همراه مسدود شده است.");

    const account = await matchIdentifier(identifier);
    if (!account) {
        // Priority 7 — record the attempt, never the credential itself.
        await recordRequestAudit(req, { event: "login.failed", ok: false, detail: { method: "password", reason: "unknown identifier" } });
        return accessFail("اطلاعات ورود معتبر نمی‌باشد.");
    }

    const withHash = await getWithHashById(account.id);
    if (!withHash || !hasPasswordMarker(withHash.password_hash) || !verifyPassword(password, withHash.password_hash)) {
        await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: account.id, actorUsername: account.username, detail: { method: "password", reason: "wrong password" } });
        return accessFail("اطلاعات ورود معتبر نمی‌باشد.");
    }

    // Priority 8 — a correct password is only the first factor. Every account
    // with an enabled second factor (staff or customer, TOTP or SMS) must
    // clear it before a session cookie is issued, so a stolen password alone
    // is not enough.
    try {
        const status = await twoFactorStatus(account.id);
        if (status.enabled) {
            const second = toEnglishDigits(String(body.second_factor ?? "")).trim();
            const auditFailure = (reason: string) => recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: account.id, actorUsername: account.username, detail: { method: "password", reason } });

            if (status.method === "sms") {
                const isRecovery = !!second && (second.includes("-") || second.length > 12);
                if (isRecovery) {
                    if (!(await verifySecondFactor(account.id, second))) {
                        await auditFailure("second factor rejected");
                        return accessFail("کد تایید دو مرحله‌ای نامعتبر است.");
                    }
                } else {
                    const phone = await getSmsTwoFactorPhone(account.id);
                    if (!phone) {
                        // Enabled but unsealed/misconfigured: fail closed, never bypass.
                        await auditFailure("sms second factor misconfigured");
                        return accessFail("تنظیمات ورود دومرحله‌ای کامل نیست.");
                    }
                    const device = await getClientDeviceToken();
                    const result = await issueInternalSms2faChallenge({
                        userId: account.id,
                        phone,
                        kind: "login",
                        clientHash: device ? await hashClientToken(device) : "",
                        ipAddress: (await getClientIp()) || undefined,
                    });
                    if (!result.ok) {
                        await auditFailure(`sms challenge failed: ${result.code}`);
                        return smsChallengeFailure(result);
                    }
                    return accessFail("کد تایید از طریق پیامک ارسال شد.", {
                        requires_second_factor: true,
                        method: "sms",
                        challenge_token: result.challengeToken,
                        masked_phone: result.maskedPhone,
                        expires_in_seconds: result.expiresInSeconds,
                    }, 401);
                }
            } else if (!(!!second && await verifySecondFactor(account.id, second))) {
                await auditFailure("second factor rejected");
                return accessFail("کد تایید دو مرحله‌ای نامعتبر است.");
            }
        }
    } catch (error) {
        if (!(error instanceof TwoFactorConfigError)) throw error;
        console.error("[2fa] configuration error:", error instanceof Error ? error.message : String(error));
        await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: account.id, actorUsername: account.username, detail: { method: "password", reason: "two_factor_misconfigured" } });
        return accessFail("تنظیمات امنیتی سرور برای ورود دومرحله‌ای کامل نیست.", {}, 503);
    }

    const token = await loginUser(account.id, "password");
    setSessionCookie(token);
    return accessOk("ورود با موفقیت انجام شد.", { user_id: account.id });
}
