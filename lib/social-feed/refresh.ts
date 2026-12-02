import { getDb, now } from "@/lib/db";
import { SocialFeedValidationError, socialId } from "./types";
import { getFeed, getSource, listFeedItems, logRefresh, saveFeedItem } from "./core";

interface RemoteMedia {
  id: string;
  kind?: string;
  media_url?: string;
  thumbnail_url?: string;
  video_url?: string;
  permalink?: string;
  caption?: string;
  alt_text?: string;
  likes?: number;
  comments?: number;
  timestamp?: string;
  product_url?: string;
  product_price?: string;
  extra?: Record<string, any>;
}

function digest(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function sampleMedia(feed: any, source: any): RemoteMedia[] {
  const seed = `${feed.slug}:${feed.hashtag || source.handle || source.id}`;
  const tags = Array.isArray(feed.allow_hashtags) ? feed.allow_hashtags : [];
  const count = Math.min(Number(feed.limit_count || 12) + 6, 40);
  return Array.from({ length: count }, (_, index) => {
    const id = `${digest(seed + index)}`;
    const tone = ["7c9c8d", "d9c5a0", "8d9fbf", "c78f81", "a58fae"][index % 5];
    const captionTags = tags.length ? ` #${tags[index % tags.length]}` : " #studio #daily";
    return {
      id,
      kind: index % 7 === 3 ? "video" : index % 5 === 2 ? "carousel" : "image",
      media_url: `/media/social/${feed.slug}/${id}.svg`,
      thumbnail_url: `/media/social/${feed.slug}/${id}-thumb.svg`,
      video_url: index % 7 === 3 ? "https://example.invalid/media.mp4" : "",
      permalink: source.handle ? `https://example.invalid/${source.handle.replace(/^@/, "")}/${id}` : "",
      caption: `${feed.title || feed.name} · item ${index + 1}${captionTags}`,
      alt_text: `${feed.title || feed.name} media ${index + 1}`,
      likes: 12 + ((index * 37) % 980),
      comments: (index * 7) % 84,
      timestamp: new Date(Date.now() - index * 3600_000).toISOString(),
      extra: { tone, source: "local-generator" },
    };
  });
}

export async function refreshFeed(feedId: number): Promise<{ inserted: number; updated: number; log: any }> {
  const feed = await getFeed(socialId(feedId, "Feed"));
  if (!feed) throw new SocialFeedValidationError("Feed not found.");
  const source = feed.source_id ? await getSource(Number(feed.source_id)) : null;
  if (feed.kind !== "hashtag" && !source) {
    await logRefresh(feed.id, null, "error", "No connected source is assigned to this feed.");
    throw new SocialFeedValidationError("No connected source is assigned to this feed.");
  }
  const items = sampleMedia(feed, source || { id: feed.id, handle: feed.hashtag });
  const existing = await listFeedItems(feed.id);
  const byRemote = new Map(existing.map((item) => [String(item.remote_id), item]));
  let inserted = 0;
  let updated = 0;
  for (let position = 0; position < items.length; position++) {
    const item = items[position];
    const prior = byRemote.get(item.id);
    await saveFeedItem({
      id: prior?.id,
      feed_id: feed.id,
      source_id: source?.id || null,
      remote_id: item.id,
      kind: item.kind || "image",
      media_url: item.media_url || "",
      thumbnail_url: item.thumbnail_url || "",
      video_url: item.video_url || "",
      permalink: item.permalink || "",
      caption: item.caption || "",
      alt_text: item.alt_text || "",
      likes: item.likes || 0,
      comments: item.comments || 0,
      timestamp: item.timestamp || "",
      product_url: item.product_url || "",
      product_price: item.product_price || "",
      hidden: prior?.hidden || 0,
      position: prior ? prior.position : position,
      extra: item.extra || {},
    }, prior ? Number(prior.id) : undefined);
    if (prior) updated++;
    else inserted++;
  }
  const log = await logRefresh(feed.id, source?.id || null, "ok", `Refreshed ${items.length} media records.`, items.length);
  await getDb().execute("UPDATE ry_socialfeeds_feeds SET updated_at=$1 WHERE id=$2", now(), feed.id);
  return { inserted, updated, log };
}

export async function refreshAllFeeds(): Promise<{ feeds: number; inserted: number; updated: number }> {
  const feeds = await getDb().many("SELECT id FROM ry_socialfeeds_feeds WHERE status='published'");
  let inserted = 0, updated = 0;
  for (const row of feeds) {
    try {
      const result = await refreshFeed(Number(row.id));
      inserted += result.inserted;
      updated += result.updated;
    } catch {
      await logRefresh(Number(row.id), null, "error", "Scheduled refresh failed.");
    }
  }
  return { feeds: feeds.length, inserted, updated };
}
