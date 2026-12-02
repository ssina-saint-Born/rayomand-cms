import { ok, fail, auth } from "@/lib/api";
import { getDb } from "@/lib/db";
import { telegramError } from "@/lib/access/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE() {
    const { user, res } = await auth("subscriber");
    if (res) return res;
    const db = getDb();
    const identity = await db.one("SELECT id FROM linked_identities WHERE provider='telegram' AND user_id=$1", user!.id);
    if (!identity) return fail(telegramError("NOT_FOUND").message_key, 404);
    const account = await db.one("SELECT email,password_hash FROM users WHERE id=$1", user!.id);
    if (!account?.password_hash && !account?.email) return fail(telegramError("LOGIN_METHOD_REQUIRED").message_key, 409);
    await db.execute("DELETE FROM linked_identities WHERE id=$1", identity.id);
    return ok({ unlinked: true });
}
