import { ok, fail, auth, readBody } from "@/lib/api";
import { getTicket, setTicketStatus, setTicketPriority, assignTicket } from "@/lib/shop/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const ticket = await getTicket(Number(params.id), { userId: user!.id, role: user!.role });
    if (!ticket) return fail("Ticket not found.", 404);
    return ok(ticket);
}

export async function PATCH(req: Request, { params }: Ctx) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const id = Number(params.id);
    const body = await readBody(req);
    try {
        if (body.status !== undefined) await setTicketStatus(id, String(body.status), user!.id);
        if (body.priority !== undefined) await setTicketPriority(id, String(body.priority));
        if (body.assigned_to !== undefined) await assignTicket(id, Number(body.assigned_to));
        return ok(await getTicket(id, { userId: user!.id, role: user!.role }));
    }
    catch (e: any) {
        return fail(e.message);
    }
}
