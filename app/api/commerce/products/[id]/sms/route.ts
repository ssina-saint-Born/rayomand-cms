import { ok, fail, auth, readBody } from "@/lib/api";
import { getProductSmsTab, saveProductSmsTab, smsGroups, contactsMobile } from "@/lib/shop/sms-newsletter";
import { getSmsSettings } from "@/lib/shop/sms";
import { sendSms } from "@/lib/shop/sms-gateways-registry";
import { replaceProductTags } from "@/lib/shop/sms-tags";
import { SM_EVENTS } from "@/lib/shop/sms-events";
import { getProduct } from "@/lib/shop/products";
import { canAccessEntity, canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: {
    params: {
        id: string;
    };
}) {
    const { user, res } = (await auth("editor"));
    if (res)
        return res;
    const id = Number(params.id);
    const context = await getEntityAccessContext("products", id);
    if (!context.row) return fail("Product not found.", 404);
    if (!canViewEntity(user!, context)) return fail("Product not found.", 404);
    const product = await getProduct(id, user);
    if (!product)
        return fail("Product not found.", 404);
    return ok({ ...(await getProductSmsTab(id)), groups: await smsGroups(id, false, false) });
}
export async function PATCH(req: Request, { params }: {
    params: {
        id: string;
    };
}) {
    const { user, res } = (await auth("editor"));
    if (res)
        return res;
    const id = Number(params.id);
    const context = await getEntityAccessContext("products", id);
    if (!context.row) return fail("Product not found.", 404);
    if (context.bundleMismatch || !canAccessEntity(user!, "edit", {
        access: context.contentType?.access,
        ownerUserId: context.ownerUserId,
        exists: true,
    })) return fail("Forbidden", 403);
    return ok(await saveProductSmsTab(id, await readBody(req)));
}
// Product Tab's manual send: an arbitrary message to a chosen newsletter group.
export async function POST(req: Request, { params }: {
    params: {
        id: string;
    };
}) {
    const { user, res } = (await auth("editor"));
    if (res)
        return res;
    const id = Number(params.id);
    const context = await getEntityAccessContext("products", id);
    if (!context.row) return fail("Product not found.", 404);
    if (context.bundleMismatch || !canAccessEntity(user!, "edit", {
        access: context.contentType?.access,
        ownerUserId: context.ownerUserId,
        exists: true,
    })) return fail("Forbidden", 403);
    const product = await getProduct(id, user);
    if (!product)
        return fail("Product not found.", 404);
    const body = await readBody(req);
    const group = String(body.group || "");
    const isCustom = !["_onsale", "_in", "_low"].includes(group);
    if (!group)
        return fail("Choose a newsletter group.");
    const settings = await getSmsSettings();
    let parent = product;
    if (product.parent_id) {
        const resolvedParent = await getProduct(product.parent_id, user!);
        if (!resolvedParent)
            return fail("Product not found.", 404);
        const parentContext = await getEntityAccessContext("products", product.parent_id);
        if (!parentContext.row || !canViewEntity(user!, parentContext))
            return fail("Product not found.", 404);
        parent = resolvedParent;
    }
    let receivers = await contactsMobile(id, group);
    if (product.parent_id)
        receivers = Array.from(new Set([...receivers, ...(await contactsMobile(product.parent_id, group))]));
    if (!receivers.length)
        return fail("This group has no subscribers.");
    const origin = new URL(req.url).origin;
    const message = await replaceProductTags(String(body.message || ""), product, parent, origin);
    if (!message.trim())
        return fail("The SMS text is empty.");
    const result = await sendSms({
        mobile: receivers, message,
        type: isCustom ? SM_EVENTS.NEWS_CUSTOM : (group === "_onsale" ? SM_EVENTS.NEWS_ONSALE_MANUAL : group === "_in" ? SM_EVENTS.NEWS_IN_STOCK_MANUAL : SM_EVENTS.NEWS_LOW_STOCK_MANUAL),
        post_id: id, post_type: "product", settings,
    });
    if (result !== true)
        return fail(typeof result === "string" ? result : "The SMS could not be sent.", 502);
    return ok({ sent: receivers.length });
}
