import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { subscribeNewsletter } from "@/lib/shop/sms-newsletter";
import { getProduct } from "@/lib/shop/products";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
    const body = await readBody(req);
    const user = await currentUser();
    const productId = Number(body.product_id || 0);
    if (!productId)
        return fail("Product ID is missing or invalid", 400);
    const product = await getProduct(productId, user);
    if (!product || product.status !== "publish")
        return fail("Product not found.", 404);
    const context = await getEntityAccessContext("products", product.id);
    if (!context.row || !canViewEntity(user, context))
        return fail("Product not found.", 404);
    const result = await subscribeNewsletter({
        productId,
        mobile: String(body.sms_mobile || ""),
        groups: body.sms_group ?? body.groups,
        loggedIn: !!user,
    });
    const payload = { success: result.ok, message: result.message };
    return ok(payload, result.status);
}
