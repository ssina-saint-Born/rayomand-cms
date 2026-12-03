import type { Metadata } from "next";
import { headers } from "next/headers";
import { LanguageProvider } from "@/components/LanguageProvider";
import { getLocale } from "@/lib/i18n-server";
import { getSettings } from "@/lib/options";
import { getSiteUrl, SITE_NAME_FALLBACK } from "@/lib/seo";
import { getDiscoverySettings } from "@/lib/discovery/settings";
import MastodonLink from "@/components/site/MastodonLink";
import "@fontsource/vazirmatn/400.css";
import "@fontsource/vazirmatn/500.css";
import "@fontsource/vazirmatn/600.css";
import "@fontsource/vazirmatn/700.css";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  // Metadata is generated at build time too, when the database may not be
  // reachable yet (Docker/Coolify build precedes the database container). Fall
  // back to defaults instead of failing the build with ENOTFOUND.
  let settings: Awaited<ReturnType<typeof getSettings>> | null = null;
  try {
    settings = await getSettings();
  } catch (error) {
    if (process.env.NEXT_PHASE !== "phase-production-build")
      throw error;
    settings = null;
  }
  const origin = await getSiteUrl().catch(() => "");
  const discovery = await getDiscoverySettings().catch(() => null);
  const mastodon = discovery?.organization?.mastodon?.trim() || "";
  const title = settings?.site_title || SITE_NAME_FALLBACK;
  const description = settings?.tagline || "Rayomand CMS — publishing, commerce and digital collections.";
  const ogImage = settings?.default_og_image ? new URL(settings.default_og_image, origin || "http://localhost").toString() : undefined;
  return {
    metadataBase: origin ? new URL(origin) : undefined,
    title: { default: title, template: `%s ${settings?.seo_title_separator || "|"} ${title}` },
    description,
    applicationName: title,
    icons: {
      icon: [
        { url: "/rayomand-icon-32.png", type: "image/png", sizes: "32x32" },
        { url: "/rayomand-icon-192.png", type: "image/png", sizes: "192x192" },
      ],
      shortcut: "/favicon.ico",
      apple: { url: "/rayomand-apple-icon.png", sizes: "180x180" },
    },
    openGraph: {
      type: "website",
      siteName: title,
      title,
      description,
      images: ogImage ? [{ url: ogImage }] : undefined,
    },
    twitter: {
      card: ogImage ? "summary_large_image" : "summary",
      site: settings?.twitter_site || undefined,
      title,
      description,
      images: ogImage ? [ogImage] : undefined,
    },
    verification: {
      google: settings?.search_verification_google || undefined,
      other: settings?.search_verification_bing
        ? { "msvalidate.01": settings.search_verification_bing }
        : undefined,
    },
    alternates: { types: { "application/rss+xml": "/journal/feed" } },
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = getLocale();
  let mastodon = "";
  try {
    mastodon = (await getDiscoverySettings()).organization?.mastodon?.trim() || "";
  } catch { /* database not ready during build */ }
  // Prime admin-authored string overrides for this request so the synchronous
  // translator picks them up everywhere.
  try {
    const { primeStringOverrides } = await import("@/lib/i18n-server");
    await primeStringOverrides();
  } catch { /* database not ready during build */ }
  const dir = locale === "fa" ? "rtl" : "ltr";
  // The middleware stamps a per-request nonce. Next.js reads `x-nonce` and
  // applies it to every script it renders, which is what lets the policy use
  // `strict-dynamic` without `unsafe-inline`.
  const nonce = headers().get("x-nonce") || undefined;
  return <html lang={locale} dir={dir}><head>{mastodon ? <MastodonLink url={mastodon} /> : null}</head><body><LanguageProvider initialLocale={locale}>{children}</LanguageProvider></body></html>;
}
