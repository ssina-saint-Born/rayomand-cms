import { ok, fail, readBody, num } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { listTickets, createTicket, unreadTicketCount } from "@/lib/shop/tickets";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const p = new URL(req.url).searchParams;
    const result = await listTickets({
        userId: user.id,
        viewer: { userId: user.id, role: user.role },
        status: p.get("status") || "any",
        page: num(p.get("page")),
        perPage: num(p.get("per_page")) || 20,
    });
    return ok({ ...result, unread_count: await unreadTicketCount(user.id, user.role) });
}

export async function POST(req: Request) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const body = await readBody(req);
    try {
        return ok(await createTicket({
            userId: user.id,
            subject: body.subject,
            body: body.body,
            orderId: body.order_id,
            priority: body.priority,
        }), 201);
    }
    catch (e: any) {
        return fail(e.message, e.status || 400);
    }
}
