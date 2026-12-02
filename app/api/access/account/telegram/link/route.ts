import { ok, fail, readBody, auth } from "@/lib/api";
import { getDb, now, withTransaction } from "@/lib/db";
import { validateTelegramInitData, consumeTelegramInitData, telegramError } from "@/lib/access/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    const { user, res } = await auth("subscriber");
    if (res) return res;
    const identity = await getDb().one("SELECT provider_id,username,avatar_url,created_at FROM linked_identities WHERE provider='telegram' AND user_id=$1", user!.id);
    return ok({ linked: identity || null });
}

export async function POST(req: Request) {
    const { user, res } = await auth("subscriber");
    if (res) return res;
    const body = await readBody(req);
    let telegram;
    try { telegram = await validateTelegramInitData(String(body.initData || "")); }
    catch (error: any) { return fail(error.message_key || error.message, error.status || 401); }
    const initHash = telegram.payload_hash;
    try {
        const identity = await withTransaction(async () => {
            const db = getDb();
            await db.one("SELECT pg_advisory_xact_lock(7845235)");
            const existing = await db.one("SELECT * FROM linked_identities WHERE provider='telegram' AND provider_id=$1", String(telegram.id));
            if (existing && Number(existing.user_id) !== user!.id) throw telegramError("ALREADY_LINKED");
            const own = await db.one("SELECT * FROM linked_identities WHERE provider='telegram' AND user_id=$1", user!.id);
            if (own && own.provider_id !== String(telegram.id)) throw telegramError("ALREADY_LINKED");
            await consumeTelegramInitData(telegram, "link", user!.id);
            if (existing) {
                await db.execute("UPDATE linked_identities SET username=$1, avatar_url=$2, last_init_hash=$3 WHERE id=$4", telegram.username, telegram.photo_url, initHash, existing.id);
                return { ...existing, username: telegram.username, avatar_url: telegram.photo_url, last_init_hash: initHash };
            }
            const inserted = await db.execute(
                "INSERT INTO linked_identities (user_id,provider,provider_id,username,avatar_url,last_init_hash,created_at) VALUES ($1,'telegram',$2,$3,$4,$5,$6) RETURNING id",
                user!.id, String(telegram.id), telegram.username, telegram.photo_url, initHash, now(),
            );
            return { id: Number(inserted.id), user_id: user!.id, provider_id: String(telegram.id), username: telegram.username, avatar_url: telegram.photo_url, created_at: now() };
        });
        return ok({ linked: identity });
    } catch (error: any) {
        return fail(error.message_key || error.message, error.status || 400);
    }
}
