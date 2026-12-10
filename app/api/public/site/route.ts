import { NextResponse } from "next/server";
import { getSettings } from "@/lib/options";
import { resolveActiveTheme } from "@/lib/theme/resolve";
import { getMenuByLocation, getMenuItems } from "@/lib/menus";
import { getSiteUrl } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/public/site — safe site bootstrap for a separate front-end.
//
// This is the adapter described in FRONTEND-INTEGRATION.md §"Public front-end
// bootstrap". It exposes only allowlisted settings and the resolved active
// theme, so a headless template can render a correct shell without ever
// touching the full options table or any private setting.
export async function GET() {
  const [settings, theme, menu, origin, storefront] = await Promise.all([
    getSettings().catch(() => null),
    resolveActiveTheme().catch(() => null),
    getMenuByLocation("primary").catch(() => null),
    getSiteUrl().catch(() => ""),
    fetchStorefront(),
  ]);

  return NextResponse.json(
    {
      site: {
        title: settings?.site_title || "Rayomand CMS",
        tagline: settings?.tagline || "",
        postsPerPage: Number(settings?.posts_per_page || 10),
        homeMode: settings?.show_on_front === "page" ? "page" : "posts",
        homePageId: Number(settings?.page_on_front || 0) || null,
        registrationEnabled: settings?.users_can_register === true,
        publicIndexing: settings?.blog_public !== false,
        privacyPageId: Number(settings?.privacy_page_id || 0) || null,
        iconUrl: settings?.site_icon ? absolute(settings.site_icon, origin) : null,
      },
      theme,
      primaryMenu: menu ? { ...menu, items: await getMenuItems(menu.id).catch(() => []) } : null,
      storefront,
    },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}

function absolute(url: string, origin: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (!origin) return url;
  return new URL(url, origin).toString();
}

/** Storefront settings are already public; reuse the same read the shop uses. */
async function fetchStorefront(): Promise<Record<string, unknown>> {
  try {
    const { getShopSettings, getDownloadsSettings } = await import("@/lib/shop/core");
    const [shop, downloads] = await Promise.all([getShopSettings(), getDownloadsSettings()]);
    return {
      currency: shop.currency,
      currency_pos: shop.currency_pos,
      enable_coupons: shop.enable_coupons,
      calc_taxes: shop.calc_taxes,
      tax_rate: shop.tax_rate,
      shop_columns: shop.shop_columns,
      enable_guest_checkout: shop.enable_guest_checkout,
      enable_reviews: shop.enable_reviews,
      enable_downloads: shop.enable_downloads,
      disable_ecommerce: downloads.disable_ecommerce,
    } as Record<string, unknown>;
  } catch {
    return {};
  }
}