import { ok, fail, readBody } from "@/lib/api";
import { createSession, setSessionCookie } from "@/lib/auth";
import { getDb, now, withTransaction } from "@/lib/db";
import { createUser } from "@/lib/users";
import { accessUsersCanRegister, defaultNewRole } from "@/lib/access/settings";
import { validateTelegramInitData, consumeTelegramInitData } from "@/lib/access/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
    const body = await readBody(req);
    let telegram;
    try { telegram = await validateTelegramInitData(String(body.initData || "")); }
    catch (error: any) { return fail(error.message_key || error.message, error.status || 401); }
    const db = getDb();
    let result: number | null;
    try {
        result = await withTransaction(async () => {
            await db.one("SELECT pg_advisory_xact_lock(7845235)");
            const linked = await db.one("SELECT user_id FROM linked_identities WHERE provider='telegram' AND provider_id=$1", String(telegram.id));
            if (linked) {
                await consumeTelegramInitData(telegram, "login", Number(linked.user_id));
                return Number(linked.user_id);
            }
            if (!await accessUsersCanRegister()) return null;
            await consumeTelegramInitData(telegram, "login");
            const id = await createUser({
                username: `tg_${telegram.id}`,
                email: null,
                password_hash: null,
                display_name: [telegram.first_name, telegram.last_name].filter(Boolean).join(" ") || `Telegram ${telegram.id}`,
                role: await defaultNewRole(),
                bio: "",
            });
            await db.execute(
                "INSERT INTO linked_identities (user_id,provider,provider_id,username,avatar_url,created_at) VALUES ($1,'telegram',$2,$3,$4,$5)",
                id, String(telegram.id), telegram.username, telegram.photo_url, now(),
            );
            return id;
        });
    } catch (error: any) {
        return fail(error.message_key || error.message, error.status || 400);
    }
    if (result === null) return fail("Registration is disabled", 403);
    const userId = result;
    await db.execute("UPDATE users SET telegram_auth_at=$1 WHERE id=$2", now(), userId);
    const user = await db.one("SELECT id,username,email,display_name,role,bio,created_at FROM users WHERE id=$1", userId);
    const token = await createSession(userId);
    setSessionCookie(token);
    return ok({ user, telegram: { id: telegram.id, username: telegram.username } });
}
