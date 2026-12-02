import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getTicket, addTicketMessage } from "@/lib/shop/tickets";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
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
    if (ticket.status === "closed") return fail("This ticket is closed.", 400);
    const body = await readBody(req);
    try {
        return ok(await addTicketMessage({
            ticketId: id,
            authorId: user.id,
            authorRole: "customer",
            body: body.body,
        }));
    }
    catch (e: any) {
        return fail(e.message);
    }
}
