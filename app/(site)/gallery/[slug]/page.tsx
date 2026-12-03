import { notFound } from "next/navigation";
import { headers } from "next/headers";
import SocialFeedView from "@/components/social-feed/SocialFeedView";
import { filterFeedItems, getFeed, getSocialSettings, listFeedItems } from "@/lib/social-feed/core";

export const dynamic = "force-dynamic";

export default async function GalleryFeedPage({ params }: { params: { slug: string } }) {
  const feed = await getFeed(params.slug).catch(() => null);
  if (!feed || feed.status !== "published") notFound();
  const items = await listFeedItems(Number(feed.id), false).catch(() => []);
  const [general, appearance, access] = await Promise.all([
    getSocialSettings("general").catch(() => ({})),
    getSocialSettings("appearance").catch(() => ({})),
    getSocialSettings("access").catch(() => ({})),
  ]);
  const initial = {
    feed: {
      id: feed.id, name: feed.name, slug: feed.slug, kind: feed.kind, hashtag: feed.hashtag,
      title: feed.title || feed.name, description: feed.description,
      layout: appearance.defaultLayout || feed.layout, theme: appearance.defaultTheme || feed.theme,
      columns: Number(feed.columns || appearance.defaultColumns || 3),
      limit: Number(feed.limit_count || appearance.defaultLimit || 12),
      imageSize: feed.image_size || appearance.defaultImageSize,
      spacing: Number(feed.spacing || appearance.defaultSpacing || 12),
      background: feed.background || appearance.defaultBackground || "#ffffff",
      showHeader: !!feed.show_header, showCaption: !!feed.show_caption, showLikes: !!feed.show_likes,
      showComments: !!feed.show_comments, showFollowButton: !!feed.show_follow_button,
      showLoadMore: !!feed.show_load_more, showLightbox: !!feed.show_lightbox,
      captionLength: Number(feed.caption_length || appearance.captionLength || 140),
      hoverCaptionLength: Number(feed.hover_caption_length || appearance.hoverCaptionLength || 180),
      customCss: !general.disableSandbox ? String(feed.custom_css || "") : "",
      customJs: !general.disableSandbox ? String(feed.custom_js || "") : "",
      requireConsent: !!access.requireConsent,
      consentLabel: access.consentLabel || "",
      consentCookieDays: Number(access.consentCookieDays || 30),
    },
    items: filterFeedItems(feed, items, { limit: Number(feed.limit_count || appearance.defaultLimit || 12) }),
    total: items.length,
  };
  return (
    <main className="rm-public-page mx-auto max-w-6xl px-4 py-10">
      <SocialFeedView slug={feed.slug} initial={initial} nonce={headers().get("x-nonce") || undefined} />
    </main>
  );
}
