import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getReferralSummary } from "@/lib/shop/referral";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    const user = await currentUser();
    if (!user) return fail("Unauthorized", 401);
    return ok(await getReferralSummary(user.id));
}
