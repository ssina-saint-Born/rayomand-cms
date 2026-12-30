import { readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { verifyPassword } from "@/lib/password";
import { accessOk, accessFail } from "@/lib/access/api";
import { Identifier } from "@/lib/access/identifier";
import { isBlocked } from "@/lib/access/firewall";
import { hasPasswordMarker } from "@/lib/access/messages";
import { getByMobile, setUserMobile, getMobile, updateUserMobileUsername } from "@/lib/access/users";
import { twoFactorStatus, TwoFactorConfigError } from "@/lib/security/two-factor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    const user = await currentUser();
    if (!user)
        return accessFail("شما وارد نشده‌اید.");
    return accessOk(null, { mobile: (await getMobile(user.id)) || "" });
}

// Require a valid, unblocked, unique mobile. Changing it also renames the
// username because mobile-based accounts are keyed by their mobile.
export async function POST(req: Request) {
    const user = await currentUser();
    if (!user)
        return accessFail("شما وارد نشده‌اید.");

    const body = await readBody(req);
    const raw = String(body.mobile ?? "").trim();
    if (!raw)
        return accessFail("لطفاً تلفن همراه خود را وارد نمایید.");

    const identifier = new Identifier(raw);
    if (!identifier.isMobile())
        return accessFail("لطفا یک تلفن همراه معتبر را ثبت کنید.");
    if (await isBlocked(identifier.getValue()))
        return accessFail("تلفن همراه وارد شده، مسدود می‌باشد.");

    const existing = await getByMobile(identifier.getValue());
    if (existing && existing.id !== user.id)
        return accessFail(`با تلفن همراه ${identifier.getValue()} یک حساب کاربری وجود دارد، لطفاً تلفن همراه دیگری وارد نمایید.`);

    const current = await getMobile(user.id);
    if (current === identifier.getValue())
        return accessOk("تلفن همراه تغییری نکرد.", { mobile: current });

    // Step 2B — SMS 2FA stays bound strictly to the sealed enrolled phone in
    // two_factor_secrets; changing users.mobile must never silently redirect
    // it. Reject while SMS 2FA is active: disable it first, then change.
    let factor: Awaited<ReturnType<typeof twoFactorStatus>>;
    try {
        factor = await twoFactorStatus(user.id);
    } catch (error) {
        if (!(error instanceof TwoFactorConfigError)) throw error;
        console.error("[2fa] configuration error:", error instanceof Error ? error.message : String(error));
        return accessFail("تنظیمات امنیتی سرور برای ورود دومرحله‌ای کامل نیست.", {}, 503);
    }
    if (factor.enabled && factor.method === "sms")
        return accessFail("برای تغییر تلفن همراه، ابتدا ورود دومرحله‌ای پیامکی را غیرفعال کنید.", {}, 409);

    // Password-bearing accounts must re-prove the password, so a hijacked
    // session cannot swap the phone (and with it every mobile-keyed identity).
    // Mobile-only NO_PASSWORD_ accounts have no password to re-prove.
    const row = (await getDb().one("SELECT password_hash FROM users WHERE id=$1", user.id)) as { password_hash: string } | undefined;
    if (hasPasswordMarker(row?.password_hash)) {
        const password = String(body.current_password ?? "");
        if (!password || !verifyPassword(password, row!.password_hash))
            return accessFail("رمز عبور فعلی معتبر نمی‌باشد.", {}, 403);
    }

    await setUserMobile(user.id, identifier.getValue());
    const target = identifier.getValue().replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    await updateUserMobileUsername(user.id, target);

    return accessOk("تلفن همراه با موفقیت به‌روزرسانی شد. لطفاً با تلفن همراه جدید وارد شوید.", {
        mobile: identifier.getValue(),
    });
}
