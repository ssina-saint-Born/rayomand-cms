import { getDb, now } from "@/lib/db";
import {
  SocialFeedValidationError, parseStringList, socialId, validateFeed, validateItem, validateSource,
} from "./types";

export const SOCIAL_DEFAULTS = {
  general: {
    preserveSettings: 0,
    usageTracking: 0,
    gdprMode: "off",
    customCss: "",
    customJs: "",
    disableResize: 0,
    disableSandbox: 0,
    enqueueUtilities: 1,
    backgroundCache: 1,
    cacheMinutes: 60,
    reportEmail: "",
  },
  display: {
    showOnDesktop: 1,
    showOnMobile: 1,
    includePages: [],
    excludePages: [],
    includePosts: [],
    excludePosts: [],
    timeSymbols: "h:m",
  },
  appearance: {
    defaultLayout: "grid",
    defaultTheme: "light",
    defaultColumns: 3,
    defaultLimit: 12,
    defaultImageSize: "medium",
    defaultSpacing: 12,
    defaultBackground: "#ffffff",
    showHeader: 1,
    showCaption: 1,
    showLikes: 1,
    showComments: 1,
    showFollowButton: 1,
    showLoadMore: 1,
    showLightbox: 1,
    captionLength: 140,
    hoverCaptionLength: 180,
  },
  access: {
    requireConsent: 0,
    consentLabel: "I agree to display media from this social network.",
    consentCookieDays: 30,
  },
  templates: [],
  themes: [],
};

export async function ensureSocialFeedDefaults(): Promise<void> {
  for (const [key, value] of Object.entries(SOCIAL_DEFAULTS)) {
    await getDb().execute(
      "INSERT INTO ry_socialfeeds_settings (key,value,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (key) DO NOTHING",
      key, JSON.stringify(value), now(),
    );
  }
}

export async function getSocialSettings(key: string): Promise<any> {
  await ensureSocialFeedDefaults();
  const row = await getDb().one("SELECT value FROM ry_socialfeeds_settings WHERE key=$1", key);
  return row ? JSON.parse(JSON.stringify(row.value)) : {};
}

export async function allSocialSettings(): Promise<Record<string, any>> {
  await ensureSocialFeedDefaults();
  const rows = await getDb().many("SELECT key,value FROM ry_socialfeeds_settings ORDER BY key");
  return Object.fromEntries(rows.map((row) => [row.key, JSON.parse(JSON.stringify(row.value))]));
}

export async function saveSocialSettings(key: string, value: any): Promise<any> {
  if (!/^[a-z0-9_-]{1,60}$/.test(key)) throw new SocialFeedValidationError("Invalid settings section.");
  await ensureSocialFeedDefaults();
  const stored = JSON.stringify(value && typeof value === "object" ? value : {});
  await getDb().execute(
    "INSERT INTO ry_socialfeeds_settings (key,value,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at",
    key, stored, now(),
  );
  return JSON.parse(stored);
}

export async function listSources(): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_socialfeeds_sources ORDER BY id DESC");
}

export async function getSource(id: number): Promise<any | null> {
  return getDb().one("SELECT * FROM ry_socialfeeds_sources WHERE id=$1", id) ?? null;
}

export async function saveSource(input: any, existingId?: number): Promise<any> {
  const v = validateSource(input, existingId);
  if (v.id) {
    await getDb().execute(
      "UPDATE ry_socialfeeds_sources SET label=$1,handle=$2,kind=$3,access_token=$4,status=$5,avatar_url=$6,bio=$7,updated_at=$8 WHERE id=$9",
      v.label, v.handle, v.kind, v.access_token, v.status, v.avatar_url, v.bio, now(), v.id,
    );
    return getSource(v.id);
  }
  const row = await getDb().execute(
    "INSERT INTO ry_socialfeeds_sources (label,handle,kind,access_token,status,avatar_url,bio,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id",
    v.label, v.handle, v.kind, v.access_token, v.status, v.avatar_url, v.bio, now(),
  );
  return getSource(Number(row.id));
}

export async function deleteSource(id: number): Promise<boolean> {
  await getDb().execute("DELETE FROM ry_socialfeeds_sources WHERE id=$1", socialId(id, "Source"));
  return true;
}

export async function listFeeds(includeDrafts = true): Promise<any[]> {
  const rows = includeDrafts
    ? await getDb().many("SELECT * FROM ry_socialfeeds_feeds ORDER BY id DESC")
    : await getDb().many("SELECT * FROM ry_socialfeeds_feeds WHERE status='published' ORDER BY id DESC");
  const counts = await getDb().many("SELECT feed_id, COUNT(*)::int AS total FROM ry_socialfeeds_items GROUP BY feed_id");
  const byFeed = new Map(counts.map((row) => [Number(row.feed_id), Number(row.total)]));
  return rows.map((row) => ({ ...row, itemCount: byFeed.get(Number(row.id)) || 0 }));
}

export async function getFeed(idOrSlug: number | string): Promise<any | null> {
  const db = getDb();
  const row = typeof idOrSlug === "number"
    ? await db.one("SELECT * FROM ry_socialfeeds_feeds WHERE id=$1", idOrSlug)
    : await db.one("SELECT * FROM ry_socialfeeds_feeds WHERE slug=$1", idOrSlug);
  return row ?? null;
}

export async function saveFeed(input: any, existingId?: number): Promise<any> {
  const v = validateFeed(input, existingId);
  if (v.slug) {
    const collision = await getDb().one("SELECT id FROM ry_socialfeeds_feeds WHERE slug=$1 AND id<>$2", v.slug, v.id || 0);
    if (collision) throw new SocialFeedValidationError("A feed with this slug already exists.");
  }
  if (v.id) {
    await getDb().execute(
      `UPDATE ry_socialfeeds_feeds SET name=$1,slug=$2,source_id=$3,kind=$4,hashtag=$5,title=$6,description=$7,
       layout=$8,theme=$9,columns=$10,limit_count=$11,image_size=$12,spacing=$13,background=$14,
       show_header=$15,show_caption=$16,show_likes=$17,show_comments=$18,show_follow_button=$19,
       show_load_more=$20,show_lightbox=$21,caption_length=$22,hover_caption_length=$23,hide_media=$24,
       include_media=$25,allow_hashtags=$26,block_hashtags=$27,custom_css=$28,custom_js=$29,
       cache_minutes=$30,status=$31,updated_at=$32 WHERE id=$33`,
      v.name, v.slug, v.source_id, v.kind, v.hashtag, v.title, v.description, v.layout, v.theme,
      v.columns, v.limit_count, v.image_size, v.spacing, v.background, v.show_header, v.show_caption,
      v.show_likes, v.show_comments, v.show_follow_button, v.show_load_more, v.show_lightbox,
      v.caption_length, v.hover_caption_length, v.hide_media, v.include_media, v.allow_hashtags,
      v.block_hashtags, v.custom_css, v.custom_js, v.cache_minutes, v.status, now(), v.id,
    );
    return getFeed(v.id);
  }
  const row = await getDb().execute(
    `INSERT INTO ry_socialfeeds_feeds (name,slug,source_id,kind,hashtag,title,description,layout,theme,columns,limit_count,
     image_size,spacing,background,show_header,show_caption,show_likes,show_comments,show_follow_button,
     show_load_more,show_lightbox,caption_length,hover_caption_length,hide_media,include_media,allow_hashtags,
     block_hashtags,custom_css,custom_js,cache_minutes,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$32) RETURNING id`,
    v.name, v.slug, v.source_id, v.kind, v.hashtag, v.title, v.description, v.layout, v.theme,
    v.columns, v.limit_count, v.image_size, v.spacing, v.background, v.show_header, v.show_caption,
    v.show_likes, v.show_comments, v.show_follow_button, v.show_load_more, v.show_lightbox,
    v.caption_length, v.hover_caption_length, v.hide_media, v.include_media, v.allow_hashtags,
    v.block_hashtags, v.custom_css, v.custom_js, v.cache_minutes, v.status, now(),
  );
  return getFeed(Number(row.id));
}

export async function deleteFeed(id: number): Promise<boolean> {
  await getDb().execute("DELETE FROM ry_socialfeeds_feeds WHERE id=$1", socialId(id, "Feed"));
  return true;
}

export async function duplicateFeed(id: number): Promise<any> {
  const feed = await getFeed(socialId(id, "Feed"));
  if (!feed) throw new SocialFeedValidationError("Feed not found.");
  let slug = `${feed.slug}-copy`;
  let n = 2;
  while (await getFeed(slug)) slug = `${feed.slug}-copy-${n++}`;
  const { id: _oldId, created_at: _created, updated_at: _updated, ...rest } = feed;
  return saveFeed({ ...rest, name: `${feed.name} (copy)`, slug });
}

export async function listFeedItems(feedId: number, includeHidden = true): Promise<any[]> {
  return getDb().many(
    includeHidden
      ? "SELECT * FROM ry_socialfeeds_items WHERE feed_id=$1 ORDER BY position ASC, id ASC"
      : "SELECT * FROM ry_socialfeeds_items WHERE feed_id=$1 AND hidden=0 ORDER BY position ASC, id ASC",
    socialId(feedId, "Feed"),
  );
}

export async function getFeedItem(id: number): Promise<any | null> {
  return getDb().one("SELECT * FROM ry_socialfeeds_items WHERE id=$1", socialId(id, "Item")) ?? null;
}

export async function saveFeedItem(input: any, existingId?: number): Promise<any> {
  const v = validateItem(input, existingId);
  await getFeed(v.feed_id);
  if (!(await getFeed(v.feed_id))) throw new SocialFeedValidationError("Feed not found.");
  if (v.id) {
    await getDb().execute(
      `UPDATE ry_socialfeeds_items SET feed_id=$1,source_id=$2,remote_id=$3,kind=$4,media_url=$5,thumbnail_url=$6,
       video_url=$7,permalink=$8,caption=$9,alt_text=$10,likes=$11,comments=$12,timestamp=$13,product_url=$14,
       product_price=$15,hidden=$16,position=$17,extra=$18::jsonb,updated_at=$19 WHERE id=$20`,
      v.feed_id, v.source_id, v.remote_id, v.kind, v.media_url, v.thumbnail_url, v.video_url, v.permalink,
      v.caption, v.alt_text, v.likes, v.comments, v.timestamp, v.product_url, v.product_price, v.hidden,
      v.position, v.extra, now(), v.id,
    );
    return getFeedItem(v.id);
  }
  const row = await getDb().execute(
    `INSERT INTO ry_socialfeeds_items (feed_id,source_id,remote_id,kind,media_url,thumbnail_url,video_url,permalink,
     caption,alt_text,likes,comments,timestamp,product_url,product_price,hidden,position,extra,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$19) RETURNING id`,
    v.feed_id, v.source_id, v.remote_id, v.kind, v.media_url, v.thumbnail_url, v.video_url, v.permalink,
    v.caption, v.alt_text, v.likes, v.comments, v.timestamp, v.product_url, v.product_price, v.hidden,
    v.position, v.extra, now(),
  );
  return getFeedItem(Number(row.id));
}

export async function deleteFeedItem(id: number): Promise<boolean> {
  await getDb().execute("DELETE FROM ry_socialfeeds_items WHERE id=$1", socialId(id, "Item"));
  return true;
}

export async function setItemHidden(id: number, hidden: boolean): Promise<any> {
  await getDb().execute("UPDATE ry_socialfeeds_items SET hidden=$1,updated_at=$2 WHERE id=$3", hidden ? 1 : 0, now(), socialId(id, "Item"));
  return getFeedItem(id);
}

export async function reorderFeedItems(feedId: number, ids: number[]): Promise<any[]> {
  const feed = await getFeed(socialId(feedId, "Feed"));
  if (!feed) throw new SocialFeedValidationError("Feed not found.");
  for (let position = 0; position < ids.length; position++) {
    await getDb().execute("UPDATE ry_socialfeeds_items SET position=$1 WHERE id=$2 AND feed_id=$3", position, socialId(ids[position], "Item"), feed.id);
  }
  return listFeedItems(feed.id);
}

export function filterFeedItems(feed: any, items: any[], options: Record<string, any> = {}): any[] {
  const hide = new Set(parseStringList(feed.hide_media).map((x) => x.toLowerCase()));
  const include = parseStringList(feed.include_media).map((x) => x.toLowerCase());
  const allowTags = parseStringList(feed.allow_hashtags).map((x) => x.toLowerCase().replace(/^#/, ""));
  const blockTags = parseStringList(feed.block_hashtags).map((x) => x.toLowerCase().replace(/^#/, ""));
  const hashtags = (caption: string) => Array.from(caption.matchAll(/#([\p{L}\p{N}_]+)/gu)).map((m) => m[1].toLowerCase());
  let result = items.filter((item) => {
    if (item.hidden) return false;
    if (hide.has(String(item.remote_id).toLowerCase()) || hide.has(String(item.media_url).toLowerCase())) return false;
    if (include.length && !include.includes(String(item.remote_id).toLowerCase())) return false;
    const tags = hashtags(String(item.caption || ""));
    if (blockTags.some((tag) => tags.includes(tag))) return false;
    if (allowTags.length && !allowTags.some((tag) => tags.includes(tag))) return false;
    return true;
  });
  const sort = String(options.sort || feed.sort || "latest");
  if (sort === "oldest") result = [...result].reverse();
  else if (sort === "likes") result = [...result].sort((a, b) => Number(b.likes) - Number(a.likes));
  else if (sort === "random") result = [...result].sort(() => Math.random() - 0.5);
  const limit = Number(options.limit) > 0 ? Math.min(Number(options.limit), 100) : Number(feed.limit_count || 12);
  const offset = Math.max(Number(options.offset) || 0, 0);
  return result.slice(offset, offset + limit);
}

export async function refreshLog(feedId?: number): Promise<any[]> {
  const feedIdParam = feedId ? socialId(feedId, "Feed") : null;
  return getDb().many(
    feedIdParam
      ? "SELECT * FROM ry_socialfeeds_refresh_log WHERE feed_id=$1 ORDER BY id DESC LIMIT 100"
      : "SELECT * FROM ry_socialfeeds_refresh_log ORDER BY id DESC LIMIT 100",
    ...(feedIdParam ? [feedIdParam] : []),
  );
}

export async function logRefresh(feedId: number | null, sourceId: number | null, status: string, message: string, itemCount = 0): Promise<any> {
  await getDb().execute(
    "INSERT INTO ry_socialfeeds_refresh_log (feed_id,source_id,status,message,item_count,created_at) VALUES ($1,$2,$3,$4,$5,$6)",
    feedId, sourceId, status, String(message).slice(0, 2000), itemCount, now(),
  );
  return refreshLog(feedId || undefined);
}

export async function socialFeedAnalytics(): Promise<any> {
  const [feeds, items, sources, hidden] = await Promise.all([
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_socialfeeds_feeds"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_socialfeeds_items"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_socialfeeds_sources"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_socialfeeds_items WHERE hidden=1"),
  ]);
  return { feeds: feeds.total, items: items.total, sources: sources.total, hidden: hidden.total };
}
