import { ok, auth, num } from "@/lib/api";
import { listTickets, listTicketStaff, openTicketCount, unreadTicketCount } from "@/lib/shop/tickets";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const p = new URL(req.url).searchParams;
    const viewer = { userId: user!.id, role: user!.role };
    const result = await listTickets({
        viewer,
        status: p.get("status") || "any",
        priority: p.get("priority") || "any",
        search: p.get("search") || undefined,
        page: num(p.get("page")),
        perPage: num(p.get("per_page")) || 20,
    });
    return ok({
        ...result,
        open_count: await openTicketCount(),
        unread_count: await unreadTicketCount(viewer.userId, viewer.role),
        staff: await listTicketStaff(),
    });
}
