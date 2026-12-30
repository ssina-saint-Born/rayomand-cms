import { createHash } from "node:crypto";
import { ok, fail, readBody } from "@/lib/api";
import { createSession, setSessionCookie } from "@/lib/auth";
import { getDb, now, withTransaction } from "@/lib/db";
import { getUser } from "@/lib/access/users";
import { toEnglishDigits } from "@/lib/access/number";
import { getClientDeviceToken, getClientIp, hashClientToken } from "@/lib/access/ip";
import { recordRequestAudit } from "@/lib/security/audit-log";
import { verifySecondFactor, TwoFactorConfigError, TWO_FACTOR_UNAVAILABLE_MESSAGE } from "@/lib/security/two-factor";
import { verifyInternalSms2faChallenge } from "@/lib/sms/hub";
import { loadSmsHubConfig } from "@/lib/sms/hub-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

class RecoveryRejectedError extends Error {}

/**
 * Step 2B — finishes a staged SMS second-factor login. Lives under /api/auth/
 * so it inherits the tight auth rate-limit bucket and the CSRF exemption for
 * anonymous staged logins. Accepts the numeric SMS code (verified through the
 * hub challenge) or a recovery code (verified through two-factor and consumed
 * together with the challenge in one transaction). No session is ever created
 * on any error path.
 */
export async function POST(req: Request) {
    const contentType = req.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json"))
        return fail("Invalid request.", 400);

    const body = await readBody(req);
    const challengeToken = String(body.challenge_token ?? "").trim();
    const code = toEnglishDigits(String(body.code ?? "")).trim();
    if (!challengeToken)
        return fail("A challenge token is required.", 400);

    const isNumeric = /^\d{6,8}$/.test(code);
    const isRecovery = !isNumeric && code.includes("-") && code.length <= 12;
    if (!isNumeric && !isRecovery)
        return fail("Enter the code you received.", 400);

    const challengeHash = createHash("sha256").update(challengeToken).digest("hex");
    const challenge = (await getDb().one(
        "SELECT challenge,user_id,kind,expires_at,consumed_at FROM two_factor_challenges WHERE challenge=$1 AND kind LIKE 'sms_login:%'",
        challengeHash,
    )) as { challenge: string; user_id: number; kind: string; expires_at: string; consumed_at: string | null } | undefined;
    if (!challenge || challenge.consumed_at)
        return fail("This verification is no longer valid. Sign in again to request a new code.", 400);
    if (new Date(challenge.expires_at).getTime() < Date.now())
        return fail("The code has expired. Request a new one.", 410);

    const userId = Number(challenge.user_id);
    const device = await getClientDeviceToken();
    const clientHash = device ? await hashClientToken(device) : "";
    const ipAddress = (await getClientIp()) || undefined;

    if (isNumeric) {
        const result = await verifyInternalSms2faChallenge({ challengeToken, code, kind: "login", userId, clientHash, ipAddress });
        if (!result.ok) {
            await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: userId, detail: { method: "2fa_sms", reason: result.code } });
            if (result.code === "too_many_attempts")
                return fail("Too many attempts. Request a new code.", 429);
            if (result.code === "challenge_expired")
                return fail("The code has expired. Request a new one.", 410);
            return fail("That code is not valid.", 400);
        }
    } else {
        // Recovery code: bind to the same access_otp row, enforce the shared
        // attempt cap and consume both rows atomically.
        const otpId = Number(String(challenge.kind).split(":")[1]);
        if (!Number.isSafeInteger(otpId) || otpId <= 0)
            return fail("That code is not valid.", 400);
        const row = (await getDb().one("SELECT * FROM access_otp WHERE id=$1", otpId)) as Record<string, any> | undefined;
        if (!row || row.scope !== "2fa:login" || row.type !== "two_factor" || Number(row.user_id) !== userId)
            return fail("That code is not valid.", 400);
        if (row.verified_at)
            return fail("This verification is no longer valid. Sign in again to request a new code.", 400);
        if (new Date(row.expires_at).getTime() < Date.now())
            return fail("The code has expired. Request a new one.", 410);
        // Identical binding rules to verifyInternalSms2faChallenge(): fail
        // closed whenever the stored row carries a client hash or address.
        if (row.client_hash && (!clientHash || String(row.client_hash) !== clientHash))
            return fail("That code is not valid.", 400);
        if (row.ip_address && (!ipAddress || String(row.ip_address) !== ipAddress))
            return fail("That code is not valid.", 400);

        const hubConfig = await loadSmsHubConfig();
        const bumped = await getDb().execute(
            "UPDATE access_otp SET attempts=attempts+1 WHERE id=$1 AND verified_at IS NULL AND attempts<$2 RETURNING id",
            otpId, hubConfig.otp.maxAttempts,
        );
        if (!bumped.changes) {
            await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: userId, detail: { method: "2fa_recovery", reason: "too_many_attempts" } });
            return fail("Too many attempts. Request a new code.", 429);
        }

        let rejected = false;
        try {
            await withTransaction(async () => {
                let recovered = false;
                try {
                    recovered = await verifySecondFactor(userId, code);
                }
                catch (error) {
                    if (error instanceof TwoFactorConfigError) throw error;
                    // The factor was disabled between challenge and verification.
                    recovered = false;
                }
                if (!recovered)
                    throw new RecoveryRejectedError();
                const db = getDb();
                const ch = await db.execute("UPDATE two_factor_challenges SET consumed_at=$1 WHERE challenge=$2 AND consumed_at IS NULL RETURNING challenge", now(), challengeHash);
                if (!ch.changes)
                    throw new RecoveryRejectedError();
                const otp = await db.execute("UPDATE access_otp SET verified_at=$1 WHERE id=$2 AND verified_at IS NULL RETURNING id", now(), otpId);
                if (!otp.changes)
                    throw new RecoveryRejectedError();
            });
        }
        catch (e) {
            if (e instanceof TwoFactorConfigError) {
                console.error("[2fa] configuration error:", e instanceof Error ? e.message : String(e));
                await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: userId, detail: { method: "2fa_recovery", reason: "two_factor_misconfigured" } });
                return fail(TWO_FACTOR_UNAVAILABLE_MESSAGE, 503);
            }
            if (!(e instanceof RecoveryRejectedError))
                throw e;
            rejected = true;
        }
        if (rejected) {
            await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: userId, detail: { method: "2fa_recovery", reason: "rejected" } });
            return fail("That code is not valid.", 400);
        }
    }

    const user = await getUser(userId);
    if (!user)
        return fail("Account no longer exists.", 400);

    const token = await createSession(userId);
    setSessionCookie(token);
    await recordRequestAudit(req, { event: "login.success", ok: true, actorUserId: userId, actorUsername: user.username, detail: { method: isNumeric ? "2fa_sms" : "2fa_recovery" } });
    return ok({ user });
}
