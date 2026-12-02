import { ok, fail, readBody, auth } from "@/lib/api";
import { getDb } from "@/lib/db";
import { listNotifications, markNotificationsRead, unreadCount, emitNotification } from "@/lib/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const url = new URL(req.url);
    const since = Number(url.searchParams.get("since") || 0);
    const limit = Number(url.searchParams.get("limit") || 100);
    const items = await listNotifications({ since: since || undefined, limit });
    return ok({ notifications: items, unread: await unreadCount() });
}

// Compose a broadcast announcement (user_id NULL) or target a single user.
export async function POST(req: Request) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const body = await readBody(req);
    const title = String(body.title || "").trim();
    const text = String(body.body || "").trim();
    if (title.length < 3) return fail("Title must be at least 3 characters.", 400);
    const level = ["info", "warning", "critical"].includes(body.level) ? body.level : "info";
    let userId: number | null = null;
    if (body.user_id) {
        const target = await getDb().one("SELECT id FROM users WHERE id=$1", Number(body.user_id));
        if (!target) return fail("Target user not found.", 404);
        userId = Number(body.user_id);
    }
    const id = await emitNotification({
        userId,
        kind: String(body.kind || "announcement"),
        title,
        body: text,
        url: String(body.url || ""),
        level,
    });
    return ok({ id }, 201);
}

export async function DELETE(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const url = new URL(req.url);
    const id = Number(url.searchParams.get("id") || 0);
    if (!id) return fail("Notification id is required.", 400);
    const r = await getDb().execute("DELETE FROM notifications WHERE id=$1", id);
    return ok({ deleted: r.changes });
}

export async function PATCH(req: Request) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Boolean) : [];
    const changed = ids.length
        ? await markNotificationsRead(ids, user!.id)
        : await markNotificationsRead((await listNotifications({ limit: 200 })).map((n) => n.id), user!.id);
    return ok({ marked: changed, unread: await unreadCount() });
}
