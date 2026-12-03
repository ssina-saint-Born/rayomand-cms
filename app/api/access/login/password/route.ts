import { readBody } from "@/lib/api";
import { setSessionCookie } from "@/lib/auth";
import { recordRequestAudit } from "@/lib/security/audit-log";
import { requiresSecondFactor, twoFactorStatus, verifySecondFactor } from "@/lib/security/two-factor";
import { guardAnonymous, accessOk, accessFail } from "@/lib/access/api";
import { Identifier } from "@/lib/access/identifier";
import { isBlocked } from "@/lib/access/firewall";
import { matchIdentifier, getWithHashById, loginUser } from "@/lib/access/users";
import { hasPasswordMarker } from "@/lib/access/messages";
import { verifyPassword } from "@/lib/password";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

    // Priority 8 — a correct password is only the first factor for accounts
    // that hold editorial power. The second factor must clear before a session
    // cookie is issued, so a stolen password alone is not enough.
    if (requiresSecondFactor(account.role)) {
        const status = await twoFactorStatus(account.id);
        if (status.enabled) {
            const second = String(body.second_factor ?? "").trim();
            const valid = !!second && await verifySecondFactor(account.id, second);
            if (!valid) {
                await recordRequestAudit(req, { event: "login.failed", ok: false, actorUserId: account.id, actorUsername: account.username, detail: { method: "password", reason: "second factor rejected" } });
                return accessFail("کد تایید دو مرحله‌ای نامعتبر است.");
            }
        }
    }

    const token = await loginUser(account.id, "password");
    setSessionCookie(token);
    return accessOk("ورود با موفقیت انجام شد.", { user_id: account.id });
}
