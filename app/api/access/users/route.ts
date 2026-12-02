import { auth } from "@/lib/api";
import { accessOk } from "@/lib/access/api";
import { collectUsers } from "@/lib/access/export-users";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await auth("administrator");
    if (res)
        return res;

    const url = new URL(req.url);
    const users = await collectUsers({
        s: url.searchParams.get("s") || undefined,
        role: url.searchParams.get("role") || undefined,
        orderby: url.searchParams.get("orderby") || undefined,
        order: url.searchParams.get("order") || undefined,
    });

    const identities = await getDb().many("SELECT user_id,provider,provider_id,username,avatar_url,created_at FROM linked_identities ORDER BY id");
    const decorated = users.map((user) => ({ ...user, linked_identities: identities.filter((identity) => Number(identity.user_id) === Number(user.id)) }));
    return accessOk(null, { users: decorated });
}
