import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getTicket } from "@/lib/shop/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    try {
        const ticket = await getTicket(Number(params.id), { userId: user.id, role: user.role });
        if (!ticket) return fail("Ticket not found.", 404);
        return ok(ticket);
    }
    catch (e: any) {
        return fail(e.message, e.status || 400);
    }
}
