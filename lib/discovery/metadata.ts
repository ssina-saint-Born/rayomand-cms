import type { Metadata } from "next";
import { getSettings, type SiteSettings } from "@/lib/options";
import type { Block } from "@/lib/types";
import { getDiscoverySettings } from "./settings";
import { getProfile } from "./store";
import type { DiscoveryProfile, DiscoverySettings } from "./types";
import { absoluteDiscoveryUrl } from "./entities";
import { defaultKindFor, effectiveIndexPolicy } from "./policy";

export interface DiscoveryPageInput {
  kind: "post" | "page" | "product" | "term" | "user";
  id: number;
  title: string;
  description?: string;
  path: string;
  image?: string | null;
  locale?: string;
  languages?: Record<string, string>;
  publishedTime?: string | null;
  modifiedTime?: string | null;
  authors?: Array<{ id?: number; name: string; url?: string }>;
  section?: string;
  tags?: string[];
  wordCount?: number;
  commentCount?: number;
  breadcrumbs?: Array<{ name: string; path: string }>;
  passwordProtected?: boolean;
  blocks?: Block[];
  type?: "article" | "website" | "collection" | "product";
  product?: {
    name: string; sku?: string; price?: number | null; currency?: string; inStock?: boolean;
    ratingValue?: number; reviewCount?: number;
  };
  personName?: string;
}

export interface DiscoveryPageSeo {
  title: string;
  description: string;
  canonical?: string;
  image?: string;
  noindex: boolean;
  follow: boolean;
  alternates?: Record<string, string>;
  openGraphTitle: string;
  openGraphDescription: string;
  twitterTitle?: string;
  twitterDescription?: string;
  origin: string;
  discovery: DiscoverySettings;
  site: SiteSettings;
  profile: DiscoveryProfile | null;
}

function ogLocale(locale?: string): string {
  const value = locale || "en";
  if (value === "fa") return "fa_IR";
  if (value === "en") return "en_US";
  return value.replace("-", "_");
}

export async function resolveDiscoveryPageSeo(
  input: DiscoveryPageInput,
  knownProfile?: DiscoveryProfile | null,
  originOverride?: string,
): Promise<DiscoveryPageSeo> {
  const [site, discovery] = await Promise.all([getSettings(), getDiscoverySettings()]);
  const profile = knownProfile === undefined ? await getProfile(input.kind, input.id) : knownProfile;
  const origin = (originOverride || site.site_url || "").replace(/\/+$/, "");
  const baseTitle = profile?.seo_title?.trim() || input.title.trim() || site.site_title || "Rayomand CMS";
  const separator = site.seo_title_separator || "·";
  const siteTitle = site.site_title || "Rayomand CMS";
  const title = profile?.seo_title?.trim() || (baseTitle === siteTitle ? siteTitle : `${baseTitle} ${separator} ${siteTitle}`);
  const description = profile?.meta_description?.trim() || input.description?.trim() || site.tagline || "";
  const canonicalPath = profile?.canonical_url?.trim() || input.path;
  const canonical = canonicalPath ? absoluteDiscoveryUrl(canonicalPath, origin) : undefined;
  const image = profile?.social_image?.trim() || input.image || site.default_og_image || site.organization_logo || "";
  const absoluteImage = image ? absoluteDiscoveryUrl(image, origin) : undefined;
  const indexPolicy = effectiveIndexPolicy(profile, defaultKindFor(input.kind), discovery);
  const noindex = !discovery.enabled ? false : !site.blog_public || !indexPolicy.index;
  const follow = indexPolicy.follow;
  const alternates: Record<string, string> = {};
  for (const [language, href] of Object.entries(input.languages || {})) {
    alternates[language] = absoluteDiscoveryUrl(href, origin);
  }
  return {
    title, description, canonical: noindex ? undefined : canonical, image: absoluteImage,
    noindex, follow, alternates: Object.keys(alternates).length ? alternates : undefined,
    openGraphTitle: profile?.social_title?.trim() || title,
    openGraphDescription: profile?.social_description?.trim() || description,
    twitterTitle: profile?.twitter_title?.trim() || (profile?.social_title?.trim() ? profile.social_title : undefined),
    twitterDescription: profile?.twitter_description?.trim() || (profile?.social_description?.trim() ? profile.social_description : undefined),
    origin, discovery, site, profile,
  };
}

export function discoveryMetadata(seo: DiscoveryPageSeo, input: DiscoveryPageInput): Metadata {
  const advanced = seo.profile?.robots_advanced || {};
  const maxImagePreview = seo.discovery.robots.max_image_preview === "none" ? "none" as const
    : seo.discovery.robots.max_image_preview === "large" ? "large" as const
      : Number(seo.discovery.robots.max_image_preview) <= 0 ? "none" as const : Number(seo.discovery.robots.max_image_preview) >= 1 ? "large" as const : "standard" as const;
  const googleBot = {
    index: !seo.noindex,
    follow: seo.follow,
    ...(advanced.noimageindex ? { noimageindex: true } : {}),
    ...(advanced.noarchive ? { noarchive: true } : {}),
    ...(advanced.nosnippet ? { nosnippet: true } : {}),
    ...(!seo.noindex && seo.discovery.robots.max_snippet >= 0 ? { "max-snippet": seo.discovery.robots.max_snippet } : {}),
    ...(!seo.noindex && seo.discovery.robots.max_video_preview >= 0 ? { "max-video-preview": seo.discovery.robots.max_video_preview } : {}),
    ...(!seo.noindex ? { "max-image-preview": maxImagePreview } : {}),
  };
  const article = input.type === "article" || input.kind === "post";
  const images = seo.image ? [{ url: seo.image, alt: seo.title }] : undefined;
  const twitterImage = seo.profile?.twitter_image?.trim()
    ? absoluteDiscoveryUrl(seo.profile.twitter_image, seo.origin)
    : seo.image;
  return {
    metadataBase: seo.origin ? new URL(seo.origin) : undefined,
    title: { absolute: seo.title },
    description: seo.description || undefined,
    alternates: seo.canonical || seo.alternates ? {
      ...(seo.canonical ? { canonical: seo.canonical } : {}),
      ...(seo.alternates ? { languages: seo.alternates } : {}),
    } : undefined,
    robots: {
      index: !seo.noindex, follow: seo.follow,
      googleBot,
    },
    verification: {
      google: seo.site.search_verification_google || undefined,
      ...(seo.site.search_verification_bing ? { other: { "msvalidate.01": seo.site.search_verification_bing } } : {}),
    },
    openGraph: {
      type: article ? "article" : "website",
      siteName: seo.site.site_title || "Rayomand CMS",
      title: seo.openGraphTitle,
      description: seo.openGraphDescription || undefined,
      url: seo.canonical,
      images,
      locale: ogLocale(input.locale),
      ...(article ? {
        publishedTime: input.publishedTime || undefined,
        modifiedTime: input.modifiedTime || undefined,
        authors: input.authors?.map((author) => author.name),
        section: input.section,
        tags: input.tags,
      } : {}),
    },
    twitter: {
      card: "summary_large_image",
      site: seo.site.twitter_site || undefined,
      title: seo.twitterTitle,
      description: seo.twitterDescription || seo.openGraphDescription || undefined,
      images: twitterImage ? [twitterImage] : undefined,
    },
  };
}

export function discoveryRobotsHeader(seo: DiscoveryPageSeo): string {
  const directives = [seo.noindex ? "noindex" : "index", seo.follow ? "follow" : "nofollow"];
  const advanced = seo.profile?.robots_advanced || {};
  if (advanced.noimageindex) directives.push("noimageindex");
  if (advanced.noarchive) directives.push("noarchive");
  if (advanced.nosnippet) directives.push("nosnippet");
  if (!seo.noindex) {
    directives.push(`max-snippet:${seo.discovery.robots.max_snippet}`, `max-video-preview:${seo.discovery.robots.max_video_preview}`, `max-image-preview:${seo.discovery.robots.max_image_preview}`);
  }
  return directives.join(", ");
}
