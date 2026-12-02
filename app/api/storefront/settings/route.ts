import { ok } from "@/lib/api";
import { getShopSettings, getDownloadsSettings } from "@/lib/shop/core";
import { getPaymentMethods } from "@/lib/shop/orders";
import { productTerms } from "@/lib/shop/products";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
    const s = (await getShopSettings());
    const downloads = (await getDownloadsSettings());
    return ok({
        currency: s.currency, currency_pos: s.currency_pos, thousand_sep: s.thousand_sep,
        decimal_sep: s.decimal_sep, num_decimals: s.num_decimals,
        enable_coupons: s.enable_coupons, calc_taxes: s.calc_taxes, tax_rate: s.tax_rate,
        shipping_flat_cost: s.shipping_flat_cost, shipping_free_min: s.shipping_free_min, shipping_pickup: s.shipping_pickup,
        enable_guest_checkout: s.enable_guest_checkout, enable_reviews: s.enable_reviews,
        review_rating_required: s.review_rating_required, shop_columns: s.shop_columns,
        weight_unit: s.weight_unit, dimension_unit: s.dimension_unit, prices_include_tax: s.prices_include_tax,
        disable_ecommerce: downloads.disable_ecommerce,
        enable_downloads: s.enable_downloads,
        downloads: {
            button_text: downloads.button_text, link_text: downloads.link_text, badge_text: downloads.badge_text, hide_badge: downloads.hide_badge,
            download_counts: downloads.download_counts, include_archive_items: downloads.include_archive_items, hide_readmore: downloads.hide_readmore, owned_include: downloads.owned_include,
            show_filename: downloads.show_filename, file_list_text: downloads.file_list_text,
            display_single: downloads.display_single, display_multi: downloads.display_multi, checkbox_error_text: downloads.checkbox_error_text,
            button_class: downloads.button_class, button_css: downloads.button_css, link_class: downloads.link_class, link_css: downloads.link_css,
            capture_email_title: downloads.capture_email_title, capture_email_title_bg: downloads.capture_email_title_bg,
            capture_email_title_colour: downloads.capture_email_title_colour, capture_email_placeholder: downloads.capture_email_placeholder,
            capture_email_button: downloads.capture_email_button, capture_email_body: downloads.capture_email_body,
            capture_email_subscribe: downloads.capture_email_subscribe, newsletter_enable: downloads.newsletter_enable,
            docviewer_enable: downloads.docviewer_enable, docviewer_link_text: downloads.docviewer_single_link_text,
        },
        payments: await getPaymentMethods(),
        categories: (await productTerms("product_cat")),
        tags: (await productTerms("product_tag")),
    });
}
