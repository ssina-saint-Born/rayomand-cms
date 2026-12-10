import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getCustomerProfile, saveCustomerProfile } from "@/lib/shop/people";
import { customerOrders } from "@/lib/shop/orders";
import { downloadHistory, freeDownloadsForUser } from "@/lib/shop/downloads";
import { getDownloadsSettings, getShopSettings } from "@/lib/shop/core";
import { isObject, listDashboardFields, readFieldValues, saveFieldValues, validateFieldValues } from "@/lib/access/profile-fields/core";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
    const user = (await currentUser());
    if (!user)
        return fail("Unauthorized", 401);
    const downloads = (await getDownloadsSettings());
    const me = user;
    // The owner's own questions, with the answers this user gave at signup.
    const profileFields = await listDashboardFields();
    return ok({
        user: { id: user.id, username: user.username, email: user.email, display_name: user.display_name },
        profile: (await getCustomerProfile(user.id)),
        profileFields,
        profileValues: (await readFieldValues(user.id, profileFields)),
        orders: (await customerOrders(user.id)),
        freeDownloads: (await getShopSettings()).enable_downloads ? (await freeDownloadsForUser(me)) : [],
        history: downloads.download_history_enable ? (await downloadHistory(me)) : [],
        historyEnabled: !!downloads.download_history_enable,
        historyTitle: downloads.download_history_title || "My Free Downloads",
        historyMessage: downloads.download_history_message || "",
    });
}
export async function PUT(req: Request) {
    const user = (await currentUser());
    if (!user)
        return fail("Unauthorized", 401);
    const body = await readBody(req);
    // A signed-in visitor may update their own answers, subject to the same
    // rules the registration form applies.
    const fields = await listDashboardFields();
    if (isObject(body.profile)) {
        const answers = body.profile as Record<string, string>;
        const problems = validateFieldValues(fields, answers);
        for (const [key, message] of Object.entries(problems)) {
            if (key === "_unknown") return fail("Some submitted fields are no longer offered.", 400);
            return fail(message, 400);
        }
        await saveFieldValues(user.id, fields, answers);
    }
    return ok((await saveCustomerProfile(user.id, body.billing, body.shipping)));
}
