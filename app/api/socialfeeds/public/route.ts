import { ok, fail } from "@/lib/api";
import { getSocialSettings } from "@/lib/social-feed/core";
import { filterFeedItems, getFeed, listFeedItems } from "@/lib/social-feed/core";
import { socialFailure } from "@/lib/social-feed/api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") || "";
  try {
    const feed = slug ? await getFeed(slug) : null;
    if (!feed || feed.status !== "published") return fail("Feed not found", 404);
    const items = await listFeedItems(Number(feed.id), false);
    const general = await getSocialSettings("general");
    const appearance = await getSocialSettings("appearance");
    const access = await getSocialSettings("access");
    return ok({
      feed: {
        id: feed.id,
        name: feed.name,
        slug: feed.slug,
        kind: feed.kind,
        hashtag: feed.hashtag,
        title: feed.title || feed.name,
        description: feed.description,
        layout: url.searchParams.get("layout") || String(appearance.defaultLayout || feed.layout),
        theme: url.searchParams.get("theme") || String(appearance.defaultTheme || feed.theme),
        columns: Number(url.searchParams.get("columns")) || Number(feed.columns || appearance.defaultColumns || 3),
        limit: Number(url.searchParams.get("limit")) || Number(feed.limit_count || appearance.defaultLimit || 12),
        imageSize: url.searchParams.get("size") || String(feed.image_size || appearance.defaultImageSize),
        spacing: Number(feed.spacing || appearance.defaultSpacing || 12),
        background: feed.background || appearance.defaultBackground || "#ffffff",
        showHeader: !!feed.show_header,
        showCaption: !!feed.show_caption,
        showLikes: !!feed.show_likes,
        showComments: !!feed.show_comments,
        showFollowButton: !!feed.show_follow_button,
        showLoadMore: !!feed.show_load_more,
        showLightbox: !!feed.show_lightbox,
        captionLength: Number(feed.caption_length || appearance.captionLength || 140),
        hoverCaptionLength: Number(feed.hover_caption_length || appearance.hoverCaptionLength || 180),
        customCss: !general.disableSandbox ? String(feed.custom_css || "") : "",
        customJs: !general.disableSandbox ? String(feed.custom_js || "") : "",
        requireConsent: !!access.requireConsent,
        consentLabel: String(access.consentLabel || ""),
        consentCookieDays: Number(access.consentCookieDays || 30),
      },
      items: filterFeedItems(feed, items, {
        sort: url.searchParams.get("sort") || "latest",
        offset: Number(url.searchParams.get("offset")) || 0,
        limit: Number(url.searchParams.get("limit")) || undefined,
      }),
      total: items.length,
    });
  } catch (error) {
    return socialFailure(error);
  }
}
