import { getDiscoveryCatalog, discoveryEntryNews, discoveryXml } from "@/lib/discovery/outputs/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function response(xml: string): Response {
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "x-robots-tag": "noindex, follow", "cache-control": "public, max-age=60, s-maxage=300" } });
}

export async function GET(request: Request) {
  const catalog = await getDiscoveryCatalog();
  if (!catalog.origin || !catalog.settings.news_enabled) return response('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>');
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  const entries = catalog.entries.flatMap((entry) => discoveryEntryNews(entry, catalog.representations).map((news) => ({ entry, news })))
    .filter(({ news }) => new Date(news.published).getTime() >= cutoff);
  const size = Math.max(100, Math.min(1000, catalog.settings.sitemap_page_size));
  const pages = Math.max(1, Math.ceil(entries.length / size));
  const requested = Number(new URL(request.url).searchParams.get("page") || 0);
  if (!requested && pages > 1) {
    const links = Array.from({ length: pages }, (_, index) => `<sitemap><loc>${discoveryXml(`${catalog.origin}/sitemap-news.xml?page=${index + 1}`)}</loc></sitemap>`).join("");
    return response(`<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${links}</sitemapindex>`);
  }
  const page = Math.max(1, Math.min(pages, requested || 1));
  const items = entries.slice((page - 1) * size, page * size).map(({ entry, news }) => `<url><loc>${discoveryXml(entry.url)}</loc><news:news><news:publication><news:name>${discoveryXml(catalog.siteTitle)}</news:name><news:language>${discoveryXml(entry.locale)}</news:language></news:publication><news:publication_date>${discoveryXml(news.published)}</news:publication_date><news:title>${discoveryXml(news.title)}</news:title>${news.image ? `<news:image><news:loc>${discoveryXml(news.image)}</news:loc></news:image>` : ""}</news:news></url>`).join("");
  return response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${items}</urlset>`);
}
