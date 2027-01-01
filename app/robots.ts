import type { MetadataRoute } from "next";
import { getSettings } from "@/lib/options";
import { resolveOrigin } from "@/lib/seo";
import { getDiscoverySettings } from "@/lib/discovery/settings";

export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const [settings, discovery] = await Promise.all([getSettings(), getDiscoverySettings()]);
  const origin = await resolveOrigin();
  const disallow = ["/studio", "/studio/", "/api/", "/auth/", "/basket", "/purchase", "/account", "/files/", "/downloads/"];
  if (settings.blog_public === false) {
    return { rules: [{ userAgent: "*", disallow: "/" }], host: origin || undefined };
  }
  const rules: MetadataRoute.Robots["rules"] = [
    { userAgent: "*", allow: "/", disallow: [...disallow, "/search?"] },
  ];
  const addBotRule = (userAgent: string, policy: "allow" | "block", paths: string[] = ["/"]) => {
    if (policy === "block") rules.push({ userAgent, disallow: paths });
    else rules.push({ userAgent, allow: "/", disallow: [] });
  };
  if (discovery.robots.bots.search === "block") {
    rules.push({ userAgent: "Googlebot", disallow: "/" }, { userAgent: "Bingbot", disallow: "/" });
  }
  if (discovery.robots.bots.rest === "block") rules.push({ userAgent: "*", disallow: ["/api/"] });
  addBotRule("AdsBot-Google", discovery.robots.bots.adsbot);
  addBotRule("Google-Extended", discovery.robots.bots.google_extended);
  addBotRule("GPTBot", discovery.robots.bots.gptbot);
  addBotRule("CCBot", discovery.robots.bots.ccbot);
  const sitemaps = origin ? [`${origin}/sitemap.xml`] : [];
  if (origin && discovery.enabled && discovery.news_enabled) sitemaps.push(`${origin}/sitemap-news.xml`);
  if (origin && discovery.enabled && discovery.video_enabled) sitemaps.push(`${origin}/sitemap-video.xml`);
  return { rules, sitemap: sitemaps.length ? sitemaps : undefined, host: origin || undefined };
}
