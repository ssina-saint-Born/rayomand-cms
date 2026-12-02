import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getSmsSettings, maybeBool, modifyMobile, productSmsSetting } from "@/lib/shop/sms";
import { smsGroups } from "@/lib/shop/sms-newsletter";
import { getCustomerProfile } from "@/lib/shop/people";
import { getProduct } from "@/lib/shop/products";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
    const p = new URL(req.url).searchParams;
    const productId = Number(p.get("product_id") || 0);
    if (!productId)
        return fail("Product ID is missing or invalid", 400);
    const user = await currentUser();
    const product = await getProduct(productId, user);
    if (!product || product.status !== "publish")
        return fail("Product not found.", 404);
    const context = await getEntityAccessContext("products", product.id);
    if (!context.row || !canViewEntity(user, context))
        return fail("Product not found.", 404);
    const settings = await getSmsSettings();
    if (!maybeBool(settings.enable_notif_sms_main))
        return ok({ enabled: false, groups: [], mode: "no", title: "", logged_in_only: false, login_text: "", logged_in: false, mobile: "" });
    const groups = await smsGroups(productId, true, true);
    const mode = String(await productSmsSetting(settings, "enable_notif_sms", productId) || "no");
    let mobile = "";
    if (user) {
        const profile = await getCustomerProfile(user.id);
        mobile = modifyMobile(String((profile.billing as any)?.phone || ""));
    }
    return ok({
        enabled: true,
        groups: Object.entries(groups).map(([code, text]) => ({ code, text })),
        mode,
        title: await productSmsSetting(settings, "notif_title", productId),
        logged_in_only: maybeBool(await productSmsSetting(settings, "notif_only_loggedin", productId)),
        login_text: await productSmsSetting(settings, "notif_only_loggedin_text", productId),
        logged_in: !!user,
        mobile,
    });
}
