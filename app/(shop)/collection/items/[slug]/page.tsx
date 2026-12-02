import type { Metadata } from "next";
import ProductDetail from "@/components/shop/ProductDetail";
import JsonLd from "@/components/seo/JsonLd";
import { getProduct } from "@/lib/shop/products";
import { getSettings } from "@/lib/options";
import { decodeSlug } from "@/lib/slug";
import { resolveOrigin } from "@/lib/seo";
import { truncate } from "@/lib/format";
import { currentUser } from "@/lib/auth";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import { getShopSettings } from "@/lib/shop/core";
import { getProfile } from "@/lib/discovery/store";
import { discoveryMetadata, resolveDiscoveryPageSeo, type DiscoveryPageInput } from "@/lib/discovery/metadata";
import { applyProfileSchema, buildDiscoveryGraph } from "@/lib/discovery/structured-data/graph";
import { applySchemaBindings } from "@/lib/discovery/structured-data/bindings";
import { applyEntityRepresentations } from "@/lib/discovery/structured-data/representations";

export const dynamic = "force-dynamic";

async function loadProduct(slug: string) {
  const user = await currentUser();
  const p = await getProduct(slug, user);
  if (!p || p.status !== "publish") return null;
  const context = await getEntityAccessContext("products", p.id);
  if (!context.row || !canViewEntity(user, context)) return null;
  return p;
}

function plain(html: string): string {
  return (html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const origin = await resolveOrigin();
  const p = await loadProduct(decodeSlug(params.slug));
  if (!p) {
    return { title: "Product not found", robots: { index: false, follow: false } };
  }
  const description = truncate(plain(p.short_description || p.description), 160);
  const profile = await getProfile("product", p.id);
  const input: DiscoveryPageInput = {
    kind: "product", id: p.id, title: p.name, description,
    path: `/collection/items/${p.slug}`, image: p.images?.[0]?.src || null,
    type: "product", publishedTime: p.created_at, modifiedTime: p.updated_at,
    tags: p.tags?.map((tag) => tag.name),
    product: { name: p.name, sku: p.sku, price: p.price, currency: (await getShopSettings()).currency, inStock: p.stock_status !== "outofstock", ratingValue: p.average_rating, reviewCount: p.rating_count },
  };
  const seo = await resolveDiscoveryPageSeo(input, profile, origin);
  return discoveryMetadata(seo, input);
}

export default async function ProductPage({ params }: { params: { slug: string } }) {
  const origin = await resolveOrigin();
  const settings = await getSettings();
  const p = await loadProduct(decodeSlug(params.slug));
  const profile = p ? await getProfile("product", p.id) : null;
  const description = p ? truncate(plain(p.short_description || p.description), 300) : "";
  const input: DiscoveryPageInput = {
    kind: "product", id: p?.id || 0, title: p?.name || "Product not found", description,
    path: p ? `/collection/items/${p.slug}` : "/collection", image: p?.images?.[0]?.src || null,
    type: p ? "product" : "collection", publishedTime: p?.created_at, modifiedTime: p?.updated_at,
    breadcrumbs: [
      { name: settings.site_title, path: "/" }, { name: "Collection", path: "/collection" },
      ...(p ? [{ name: profile?.breadcrumb_title || p.name, path: `/collection/items/${p.slug}` }] : []),
    ],
    product: p ? { name: p.name, sku: p.sku, price: p.price, currency: (await getShopSettings()).currency, inStock: p.stock_status !== "outofstock", ratingValue: p.average_rating, reviewCount: p.rating_count } : undefined,
  };
  const seo = await resolveDiscoveryPageSeo(input, profile, origin);
  const profiled = applyProfileSchema(buildDiscoveryGraph({
    origin: seo.origin, path: input.path, canonical: seo.canonical, title: input.title,
    description, image: seo.image, type: input.type || "website",
    publishedTime: input.publishedTime, modifiedTime: input.modifiedTime,
    breadcrumbs: input.breadcrumbs, product: input.product,
  }, seo.discovery, seo.site), profile, seo.canonical);
  const jsonLd = p ? await applyEntityRepresentations(await applySchemaBindings(profiled, "product", p.id, seo.canonical), "product", p.id, seo.canonical) : profiled;
  return (
    <>
      <JsonLd data={jsonLd} />
      <ProductDetail />
    </>
  );
}
