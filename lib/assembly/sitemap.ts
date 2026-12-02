import { getDb } from "@/lib/db";
import { absoluteUrl, resolveOrigin } from "@/lib/seo";
import { getAssemblySettings } from "./settings";
import { safeEscapeHtml } from "./utils";
import { accessibleForumIds } from "./access";
import { viewerFromUser } from "./permissions";

function escapeXml(value: string): string {
  return safeEscapeHtml(value).replace(/'/g, "&apos;");
}

function slugSegment(value: unknown): string {
  return encodeURIComponent(String(value || ""));
}

export async function assemblySitemap(type: "forums" | "topics" | "members"): Promise<string> {
  const origin = await resolveOrigin();
  const forumIds = await accessibleForumIds(viewerFromUser(null));
  const rows = type === "forums"
    ? await getDb().many("SELECT slug,updated_at FROM ry_assembly_forums WHERE status='active' AND id=ANY($1::int[])", forumIds)
    : type === "topics"
      ? await getDb().many("SELECT slug,updated_at FROM ry_assembly_topics WHERE status='approved' AND private=0 AND forum_id=ANY($1::int[]) ORDER BY id DESC LIMIT 1000", forumIds)
      : await getDb().many("SELECT u.username AS slug,p.updated_at FROM ry_assembly_profiles p JOIN users u ON u.id=p.user_id WHERE p.status='active' ORDER BY p.points DESC LIMIT 1000");
  const entries = rows.map((row) => {
    const path = type === "forums" ? `/assembly/f/${slugSegment(row.slug)}` : type === "topics" ? `/assembly/t/${slugSegment(row.slug)}` : `/assembly/members/${slugSegment(row.slug)}`;
    const url = escapeXml(absoluteUrl(origin, path));
    return `<url><loc>${url}</loc><lastmod>${escapeXml(String(row.updated_at || "").slice(0, 10))}</lastmod></url>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>`;
}

export async function assemblySitemapIndex(): Promise<string> {
  const settings = await getAssemblySettings();
  const origin = await resolveOrigin();
  const maps: string[] = [];
  if (settings.forumSitemap) maps.push("forums");
  if (settings.topicSitemap) maps.push("topics");
  if (settings.memberSitemaps) maps.push("members");
  const entries = maps.map((type) => `<sitemap><loc>${escapeXml(absoluteUrl(origin, `/assembly/${type}-sitemap.xml`))}</loc></sitemap>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</sitemapindex>`;
}

export async function assemblyFeed(forumId?: number): Promise<string> {
  const settings = await getAssemblySettings();
  if (!settings.feeds) return "";
  const origin = await resolveOrigin();
  const forumIds = await accessibleForumIds(viewerFromUser(null));
  if (forumId && !forumIds.includes(forumId)) return "";
  const where = "status='approved' AND private=0 AND forum_id=ANY($1::int[])";
  const rows = await getDb().many(
    `SELECT id,title,slug,created_at FROM ry_assembly_topics WHERE ${where} ORDER BY created_at DESC LIMIT 20`, forumIds,
  );
  const items = rows.map((row) => {
    const url = escapeXml(absoluteUrl(origin, `/assembly/t/${slugSegment(row.slug)}`));
    return `<item><title>${escapeXml(row.title)}</title><link>${url}</link><guid>${url}</guid><pubDate>${new Date(row.created_at).toUTCString()}</pubDate></item>`;
  }).join("\n");
  const channelUrl = escapeXml(absoluteUrl(origin, "/assembly"));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Assembly discussions</title><link>${channelUrl}</link><description>Latest discussions</description>\n${items}\n</channel></rss>`;
}
