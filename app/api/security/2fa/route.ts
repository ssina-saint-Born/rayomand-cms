import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { disableTotp, enableTotp, enrollTotpSecret, generateTotpSecret, requiresSecondFactor, twoFactorStatus, verifySecondFactor } from "@/lib/security/two-factor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current second-factor state for the signed-in account. */
export async function GET() {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    return ok(await twoFactorStatus(user.id));
}

/**
 * Enrollment: mints a secret and returns the `otpauth://` URI the authenticator
 * app consumes. The secret is inert until it is enabled with a live code.
 */
export async function POST(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    if (!requiresSecondFactor(user.role)) return fail("This account does not require a second factor.", 400);

    const body = await readBody(req);
    const action = String(body.action || "enroll");

    if (action === "disable") {
        // Turning the factor off must be re-proven with the password, so a
        // hijacked session cannot silently remove the second lock.
        const password = String(body.password || "");
        const row = (await getDb().one("SELECT password_hash FROM users WHERE id=$1", user.id)) as { password_hash: string } | undefined;
        if (!row?.password_hash) return fail("This account has no password to verify.", 400);
        const { verifyPassword } = await import("@/lib/password");
        if (!verifyPassword(password, row.password_hash)) return fail("Password is incorrect.", 400);
        await disableTotp(user.id);
        return ok({ enabled: false });
    }

    const secret = generateTotpSecret();
    const settings = await getSettings().catch(() => null);
    const issuer = settings?.site_title || "Rayomand CMS";
    const uri = await enrollTotpSecret(user.id, secret, issuer, user.username);
    return ok({ enabled: false, secret, uri, step: 30, digits: 6 });
}

/** Confirms possession with a live code and turns the factor on. */
export async function PUT(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const body = await readBody(req);
    const code = String(body.code || "").trim();
    if (!code) return fail("A code from your authenticator app is required.", 400);
    try {
        const { recoveryCodes } = await enableTotp(user.id, code);
        // Shown once: only hashes of the recovery codes are stored.
        return ok({ enabled: true, recovery_codes: recoveryCodes });
    } catch (error) {
        return fail((error as Error).message, 400);
    }
}

/** Proves a second factor without issuing a session (used by the login step). */
export async function PATCH(req: Request) {
    const body = await readBody(req);
    const userId = Number(body.user_id);
    const code = String(body.code || "").trim();
    if (!Number.isInteger(userId) || userId <= 0) return fail("Invalid account.", 400);
    const okFlag = code ? await verifySecondFactor(userId, code) : false;
    return ok({ verified: okFlag });
}