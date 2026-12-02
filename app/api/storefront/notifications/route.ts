import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { listNotifications, markNotificationsRead, unreadCount } from "@/lib/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const url = new URL(req.url);
    const since = Number(url.searchParams.get("since") || 0);
    const limit = Number(url.searchParams.get("limit") || 50);
    const items = await listNotifications({ userId: user.id, since: since || undefined, limit });
    return ok({ notifications: items, unread: await unreadCount(user.id) });
}

export async function POST(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Boolean) : [];
    const changed = ids.length
        ? await markNotificationsRead(ids, user.id)
        : await markNotificationsRead((await listNotifications({ userId: user.id, limit: 200 })).map((n) => n.id), user.id);
    return ok({ marked: changed, unread: await unreadCount(user.id) });
}
