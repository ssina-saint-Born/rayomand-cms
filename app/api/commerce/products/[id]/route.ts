import { ok, fail, readBody, auth } from "@/lib/api";
import { deleteProduct, getProduct, updateProduct, invalidateProductCache } from "@/lib/shop/products";
import { dispatchProductSaveSms } from "@/lib/shop/sms-events";
import { assertEntityAccess, canViewEntity, getEntityAccessContext, isManager } from "@/lib/modeling/access";
import { attachIndexNowPublishResult } from "@/lib/discovery/http";
import { invalidateDiscovery } from "@/lib/discovery/cache";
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
    if (!context.row || !canViewEntity(user!, context))
        return fail("Product not found.", 404);
    const product = (await getProduct(id, user, { discovery: true }));
    if (!product)
        return fail("Product not found.", 404);
    return ok(product);
}
export async function PATCH(req: Request, { params }: {
    params: {
        id: string;
    };
}) {
    const { user, res } = (await auth("contributor"));
    if (res)
        return res;
    const id = Number(params.id);
    try {
        const context = await getEntityAccessContext("products", id);
        if (!context.row) return fail("Product not found.", 404);
        if (context.bundleMismatch) return fail("Forbidden", 403);
        if (context.contentType) await assertEntityAccess(user!, "edit", context);
        else if (!isManager(user!)) return fail("Forbidden", 403);
        const previous = await getProduct(id, user);
        const saved = await updateProduct(id, await readBody(req), user!);
        await invalidateProductCache();
        await invalidateDiscovery("all", `product:${id}`);
        await dispatchProductSaveSms(previous, saved);
        return attachIndexNowPublishResult(ok(saved), "product", id, previous?.status || null);
    }
    catch (e: any) {
        const message = String(e?.message || "Product could not be updated.");
        return fail(message, message === "Forbidden" ? 403 : /not found/i.test(message) ? 404 : 400);
    }
}
export async function DELETE(_req: Request, { params }: {
    params: {
        id: string;
    };
}) {
    const { user, res } = (await auth("contributor"));
    if (res)
        return res;
    try {
        (await deleteProduct(Number(params.id), user!));
        await invalidateProductCache();
        await invalidateDiscovery("all", `product:${Number(params.id)}`);
        return ok({ deleted: true });
    }
    catch (e: any) {
        const message = String(e?.message || "Product could not be deleted.");
        return fail(message, message === "Forbidden" ? 403 : /not found/i.test(message) ? 404 : 400);
    }
}
