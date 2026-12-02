import { ok, fail, readBody, auth, num } from "@/lib/api";
import { createProduct, listProducts, invalidateProductCache } from "@/lib/shop/products";
import { attachIndexNowPublishResult } from "@/lib/discovery/http";
import { invalidateDiscovery } from "@/lib/discovery/cache";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
    const { user, res } = (await auth("editor"));
    if (res)
        return res;
    const p = new URL(req.url).searchParams;
    return ok((await listProducts({
        search: p.get("search") || undefined,
        status: p.get("status") || "any",
        type: p.get("type") || undefined,
        category: p.get("category") || undefined,
        orderby: p.get("orderby") || "date",
        order: p.get("order") || "desc",
        page: num(p.get("page")),
        perPage: num(p.get("per_page")) || 20,
        viewer: user!,
    })));
}
export async function POST(req: Request) {
    const { user, res } = (await auth("contributor"));
    if (res)
        return res;
    try {
        const product = await createProduct(await readBody(req), user!);
        await invalidateProductCache();
        await invalidateDiscovery("all", `product:${product.id}`);
        return attachIndexNowPublishResult(ok(product, 201), "product", product.id, null);
    }
    catch (e: any) {
        const message = String(e?.message || "Product could not be created.");
        return fail(message, message === "Forbidden" ? 403 : /not found/i.test(message) ? 404 : 400);
    }
}
