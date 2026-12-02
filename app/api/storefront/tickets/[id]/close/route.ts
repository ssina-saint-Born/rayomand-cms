import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getTicket, setTicketStatus } from "@/lib/shop/tickets";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: { id: string } }) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    const id = Number(params.id);
    let ticket;
    try {
        ticket = await getTicket(id, { userId: user.id, role: user.role });
    }
    catch (e: any) {
        return fail(e.message, e.status || 400);
    }
    if (!ticket) return fail("Ticket not found.", 404);
    if (ticket.user_id !== user.id) return fail("Forbidden", 403);
    try {
        return ok(await setTicketStatus(id, "closed", user.id));
    }
    catch (e: any) {
        return fail(e.message);
    }
}
