import type { MetadataRoute } from "next";
import { getDiscoveryCatalog } from "@/lib/discovery/outputs/catalog";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function generateSitemaps(): Promise<Array<{ id: number }>> {
  const catalog = await getDiscoveryCatalog();
  const size = Math.max(100, Math.min(1000, catalog.settings.sitemap_page_size));
  const count = Math.max(1, Math.ceil(catalog.entries.length / size));
  return Array.from({ length: count }, (_, index) => ({ id: index }));
}

export default async function sitemap({ id }: { id: number }): Promise<MetadataRoute.Sitemap> {
  const catalog = await getDiscoveryCatalog();
  const size = Math.max(100, Math.min(1000, catalog.settings.sitemap_page_size));
  const start = Math.max(0, Number(id) || 0) * size;
  return catalog.entries.slice(start, start + size).map((entry) => ({
    url: entry.url,
    lastModified: entry.modified || undefined,
    changeFrequency: entry.kind === "static" ? "daily" : entry.kind === "product" ? "weekly" : "monthly",
    priority: entry.kind === "static" ? 1 : entry.kind === "post" ? 0.9 : entry.kind === "product" ? 0.7 : 0.5,
    alternates: Object.keys(entry.alternates).length > 1 ? { languages: entry.alternates } : undefined,
    images: entry.images.length ? entry.images : undefined,
  }));
}
