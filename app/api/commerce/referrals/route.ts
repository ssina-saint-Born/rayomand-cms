import { ok, auth, num } from "@/lib/api";
import { listReferrals } from "@/lib/shop/referral";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const { res } = await auth("editor");
    if (res) return res;
    const p = new URL(req.url).searchParams;
    return ok(await listReferrals({ page: num(p.get("page")), perPage: num(p.get("per_page")) || 20 }));
}
