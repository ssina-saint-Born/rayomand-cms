import { getDiscoveryCatalog, discoveryXml } from "@/lib/discovery/outputs/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const catalog = await getDiscoveryCatalog();
  const entries = catalog.entries.filter((entry) => entry.kind !== "static");
  const items = entries.map((entry) => `<url><loc>${discoveryXml(entry.url)}</loc><lastmod>${discoveryXml(entry.modified)}</lastmod></url>`).join("");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</urlset>`, {
    headers: { "content-type": "application/xml; charset=utf-8", "x-robots-tag": "noindex, follow", "cache-control": "public, max-age=60, s-maxage=300" },
  });
}
