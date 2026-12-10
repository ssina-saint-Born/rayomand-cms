import { getSettings } from "@/lib/options";
import { getUserByUsername, createUser } from "@/lib/users";
import { hashPassword } from "@/lib/password";
import { createSession, setSessionCookie } from "@/lib/auth";
import { emitNotification } from "@/lib/notifications";
import { ok, fail, readBody } from "@/lib/api";
import { slugify } from "@/lib/format";
import { withTransaction, getDb } from "@/lib/db";
import { attributeReferral } from "@/lib/shop/referral";
import { isObject, listRegisterFields, saveFieldValues, validateFieldValues } from "@/lib/access/profile-fields/core";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
    const settings = (await getSettings());
    if (!settings.users_can_register)
        return fail("Registration is disabled", 403);
    const body = await readBody(req);
    const rawUsername = String(body.username || "").trim();
    const username = slugify(rawUsername).replace(/-/g, "");
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const ref = body.ref ? String(body.ref).trim().slice(0, 32) : "";
    if (!rawUsername || !email || !password)
        return fail("Username, email and password are required");
    if (!/^[\p{L}\p{N}_.-]{3,64}$/u.test(rawUsername))
        return fail("Username must contain 3–64 letters, numbers, dots, dashes or underscores.");
    if (password.length < 12)
        return fail("Password must be at least 12 characters");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("A valid email address is required");
    if ((await getUserByUsername(username)))
        return fail("Username already exists", 409);
    if (await getDb().one("SELECT id FROM users WHERE lower(email)=lower($1)", email))
        return fail("Email already exists", 409);
    // The owner's own questions on top of username/email/password. Answers are
    // validated against the live definitions, so a form built for an older
    // field list cannot smuggle in values that are no longer offered.
    const fields = await listRegisterFields();
    const answers = isObject(body.profile) ? (body.profile as Record<string, string>) : {};
    const problems = validateFieldValues(fields, answers);
    if (problems._unknown) return fail("Some submitted fields are no longer offered.", 400);
    for (const [key, message] of Object.entries(problems))
        if (key !== "_unknown") return fail(message, 400);
    let id: number;
    let referrerId: number | null = null;
    try {
        id = await withTransaction(async () => {
            await getDb().one("SELECT pg_advisory_xact_lock(7845236)");
            if (await getUserByUsername(username))
                throw new Error("Username already exists");
            if (await getDb().one("SELECT id FROM users WHERE lower(email)=lower($1)", email))
                throw new Error("Email already exists");
            const newId = await createUser({
                username,
                email,
                password_hash: hashPassword(password),
                display_name: username,
                role: settings.default_role === "customer" ? "customer" : "subscriber",
            });
            referrerId = await attributeReferral(ref, newId, "register");
            return newId;
        });
    } catch (error: any) {
        if (error.code === "23505")
            return fail("Username or email already exists", 409);
        return fail(error.message || "Registration failed", error.message === "Username already exists" || error.message === "Email already exists" ? 409 : 400);
    }
    if (fields.length) await saveFieldValues(id, fields, answers);
    if (referrerId) {
        await emitNotification({
            userId: referrerId,
            kind: "referral.signup",
            title: "New referral signup",
            body: "Someone signed up with your referral code.",
            url: "/account",
            dedupeKey: `referral.signup:${id}`,
        }).catch(() => { });
    }
    const token = (await createSession(id));
    setSessionCookie(token);
    return ok({ id, username }, 201);
}
