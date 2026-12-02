import { ok, fail } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getProduct, listProducts } from "@/lib/shop/products";
import { offerState } from "@/lib/shop/downloads";
import { listReviews } from "@/lib/shop/people";
import { getDownloadsSettings } from "@/lib/shop/core";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: {
    params: {
        id: string;
    };
}) {
    const id = Number(params.id);
    const user = (await currentUser());
    const lookup = Number.isNaN(id) ? params.id : id;
    const product = (await getProduct(lookup, user));
    if (!product || product.status !== "publish")
        return fail("Product not found.", 404);
    const context = await getEntityAccessContext("products", product.id);
    if (!context.row || !canViewEntity(user, context))
        return fail("Product not found.", 404);
    const downloads = (await getDownloadsSettings());
    const state = (await offerState(product, user, downloads));
    const reviews = (await listReviews({ productId: product.id, status: "approved" }));
    const related = product.categories?.length
        ? (await listProducts({ category: String(product.categories[0].id), perPage: 4, exclude: [product.id], visibility: true, viewer: user })).items
        : [];
    return ok({ product, state, reviews, related, settings: { button_text: downloads.button_text, badge_text: downloads.badge_text, hide_badge: downloads.hide_badge, download_counts: downloads.download_counts, show_filename: downloads.show_filename, file_list_text: downloads.file_list_text, display_single: downloads.display_single, display_multi: downloads.display_multi, docviewer_enable: downloads.docviewer_enable, docviewer_link_text: downloads.docviewer_single_link_text, download_history_enable: downloads.download_history_enable } });
}
