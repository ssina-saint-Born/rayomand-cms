import { ok, fail, auth, readBody } from "@/lib/api";
import { getTicket, addTicketMessage, setTicketStatus } from "@/lib/shop/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export async function POST(req: Request, { params }: Ctx) {
    const { user, res } = await auth("editor");
    if (res) return res;
    const id = Number(params.id);
    const ticket = await getTicket(id, { userId: user!.id, role: user!.role });
    if (!ticket) return fail("Ticket not found.", 404);
    const body = await readBody(req);
    try {
        const detail = await addTicketMessage({
            ticketId: id,
            authorId: user!.id,
            authorRole: "support",
            body: body.body,
            attachmentIds: Array.isArray(body.attachment_ids) ? body.attachment_ids.map(Number) : undefined,
        });
        if (body.close) return ok(await setTicketStatus(id, "closed", user!.id));
        return ok(detail);
    }
    catch (e: any) {
        return fail(e.message);
    }
}
