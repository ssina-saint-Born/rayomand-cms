import { getDiscoveryCatalog, discoveryEntryVideos, discoveryXml } from "@/lib/discovery/outputs/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function response(xml: string): Response {
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "x-robots-tag": "noindex, follow", "cache-control": "public, max-age=60, s-maxage=300" } });
}

export async function GET(request: Request) {
  const catalog = await getDiscoveryCatalog();
  if (!catalog.origin || !catalog.settings.video_enabled) return response('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>');
  const entries = catalog.entries.flatMap((entry) => discoveryEntryVideos(entry, catalog.representations).filter((video) => video.thumbnail || entry.images[0]?.url).map((video) => ({ entry, video })));
  const size = Math.max(100, Math.min(1000, catalog.settings.sitemap_page_size));
  const pages = Math.max(1, Math.ceil(entries.length / size));
  const requested = Number(new URL(request.url).searchParams.get("page") || 0);
  if (!requested && pages > 1) {
    const links = Array.from({ length: pages }, (_, index) => `<sitemap><loc>${discoveryXml(`${catalog.origin}/sitemap-video.xml?page=${index + 1}`)}</loc></sitemap>`).join("");
    return response(`<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${links}</sitemapindex>`);
  }
  const page = Math.max(1, Math.min(pages, requested || 1));
  const items = entries.slice((page - 1) * size, page * size).map(({ entry, video }) => `<url><loc>${discoveryXml(entry.url)}</loc><video:video><video:thumbnail_loc>${discoveryXml(video.thumbnail || entry.images[0]?.url)}</video:thumbnail_loc><video:title>${discoveryXml(video.title)}</video:title><video:description>${discoveryXml(video.description || video.title)}</video:description><video:content_loc>${discoveryXml(video.url)}</video:content_loc><video:player_loc>${discoveryXml(video.url)}</video:player_loc><video:publication_date>${discoveryXml(entry.published || entry.modified)}</video:publication_date></video:video></url>`).join("");
  return response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">${items}</urlset>`);
}
