import { ok, fail, readBody, auth } from "@/lib/api";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const url = new URL(req.url);
    const status = url.searchParams.get("status") || "any";
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const perPage = Math.min(100, Math.max(10, Number(url.searchParams.get("per_page") || 30)));
    const where = status === "handled" ? "WHERE handled=1" : status === "unhandled" ? "WHERE handled=0" : "";
    const total = Number((await getDb().one(`SELECT COUNT(*) c FROM contact_messages ${where}`)).c);
    const items = await getDb().many(
        `SELECT * FROM contact_messages ${where} ORDER BY id DESC LIMIT $1 OFFSET $2`,
        perPage, (page - 1) * perPage,
    );
    return ok({ items, total, page, per_page: perPage, pages: Math.max(1, Math.ceil(total / perPage)), unhandled: Number((await getDb().one("SELECT COUNT(*) c FROM contact_messages WHERE handled=0")).c) });
}

export async function PATCH(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const body = await readBody(req);
    const id = Number(body.id || 0);
    if (!id) return fail("Message id is required.", 400);
    const handled = body.handled === false || body.handled === 0 || body.handled === "0" ? 0 : 1;
    await getDb().execute("UPDATE contact_messages SET handled=$1 WHERE id=$2", handled, id);
    return ok({ id, handled });
}

export async function DELETE(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const url = new URL(req.url);
    const id = Number(url.searchParams.get("id") || 0);
    if (!id) return fail("Message id is required.", 400);
    const result = await getDb().execute("DELETE FROM contact_messages WHERE id=$1", id);
    return ok({ deleted: result.changes });
}
