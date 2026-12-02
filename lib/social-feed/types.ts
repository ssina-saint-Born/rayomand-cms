export const SOCIAL_FEED_STATUSES = ["draft", "published", "archived"] as const;
export const SOCIAL_SOURCE_KINDS = ["profile", "hashtag", "mixed"] as const;
export const SOCIAL_FEED_LAYOUTS = ["grid", "carousel", "masonry", "highlight", "list"] as const;
export const SOCIAL_FEED_THEMES = ["light", "dark", "minimal", "rounded", "gallery"] as const;
export const SOCIAL_IMAGE_SIZES = ["thumbnail", "medium", "large", "original"] as const;

export class SocialFeedValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SocialFeedValidationError";
  }
}

function requiredText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new SocialFeedValidationError(`${label} is required.`);
  const text = value.trim();
  if (text.length > max) throw new SocialFeedValidationError(`${label} must be ${max} characters or fewer.`);
  return text;
}

function optionalText(value: unknown, label: string, max: number, fallback = ""): string {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") throw new SocialFeedValidationError(`${label} must be text.`);
  if (value.trim().length > max) throw new SocialFeedValidationError(`${label} must be ${max} characters or fewer.`);
  return value.trim();
}

export function socialId(value: unknown, label = "ID"): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new SocialFeedValidationError(`A valid ${label} is required.`);
  return id;
}

export function optionalSocialId(value: unknown, label = "ID"): number | null {
  if (value === undefined || value === null || value === "") return null;
  return socialId(value, label);
}

export function socialSlug(value: unknown): string {
  const slug = requiredText(value, "Slug", 200).toLowerCase();
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u.test(slug)) throw new SocialFeedValidationError("Slug may contain letters, numbers, hyphens and underscores.");
  return slug;
}

export function oneOf<T extends readonly string[]>(value: unknown, allowed: T, label: string, fallback: T[number]): T[number] {
  if (value === undefined || value === null || value === "") return fallback;
  if (!allowed.includes(String(value) as T[number])) throw new SocialFeedValidationError(`Invalid ${label}.`);
  return String(value) as T[number];
}

function intInRange(value: unknown, label: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new SocialFeedValidationError(`${label} must be between ${min} and ${max}.`);
  return n;
}

function boolFlag(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1 || value === "1" ? 1 : 0;
}

function stringList(value: unknown, label: string): string {
  if (Array.isArray(value)) return JSON.stringify(value.map((item) => requiredText(item, label, 120)).slice(0, 100));
  if (typeof value !== "string" || !value.trim()) return "[]";
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return JSON.stringify(parsed.map((item: unknown) => requiredText(item, label, 120)).slice(0, 100));
  } catch { /* comma-separated fallback */ }
  return JSON.stringify(value.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 100));
}

export function socialSafeUrl(value: unknown, schemes: string[] = ["http:", "https:"]): string {
  const raw = String(value || "").trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return "";
  try {
    const parsed = new URL(raw, "https://local.invalid/");
    if (!schemes.includes(parsed.protocol)) return "";
    if (parsed.username || parsed.password) return "";
    return raw;
  } catch {
    return "";
  }
}

export function parseStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return String(value || "").split(",").map((x) => x.trim()).filter(Boolean);
  }
}

export function validateSource(input: any, existingId?: number) {
  const label = requiredText(input.label, "Label", 120);
  const handle = optionalText(input.handle, "Handle", 120);
  if (!handle && !String(input.access_token || "").trim()) throw new SocialFeedValidationError("Handle or access token is required.");
  return {
    id: existingId ?? null,
    label,
    handle,
    kind: oneOf(input.kind, SOCIAL_SOURCE_KINDS, "Source kind", "profile"),
    access_token: optionalText(input.access_token, "Access token", 1000),
    status: oneOf(input.status, ["active", "paused", "error"] as const, "Status", "active"),
    avatar_url: optionalText(input.avatar_url, "Avatar URL", 2000),
    bio: optionalText(input.bio, "Bio", 2000),
  };
}

export function validateFeed(input: any, existingId?: number) {
  return {
    id: existingId ?? null,
    name: requiredText(input.name, "Name", 120),
    slug: socialSlug(input.slug),
    source_id: optionalSocialId(input.source_id, "Source"),
    kind: oneOf(input.kind, SOCIAL_SOURCE_KINDS, "Feed kind", "profile"),
    hashtag: optionalText(input.hashtag, "Hashtag", 120).replace(/^#/, ""),
    title: optionalText(input.title, "Title", 160),
    description: optionalText(input.description, "Description", 2000),
    layout: oneOf(input.layout, SOCIAL_FEED_LAYOUTS, "Layout", "grid"),
    theme: oneOf(input.theme, SOCIAL_FEED_THEMES, "Theme", "light"),
    columns: intInRange(input.columns, "Columns", 1, 8, 3),
    limit_count: intInRange(input.limit_count, "Item limit", 1, 100, 12),
    image_size: oneOf(input.image_size, SOCIAL_IMAGE_SIZES, "Image size", "medium"),
    spacing: intInRange(input.spacing, "Spacing", 0, 60, 12),
    background: /^#[0-9a-fA-F]{6}$/.test(String(input.background || "")) ? String(input.background) : "#ffffff",
    show_header: boolFlag(input.show_header, 1),
    show_caption: boolFlag(input.show_caption, 1),
    show_likes: boolFlag(input.show_likes, 1),
    show_comments: boolFlag(input.show_comments, 1),
    show_follow_button: boolFlag(input.show_follow_button, 1),
    show_load_more: boolFlag(input.show_load_more, 1),
    show_lightbox: boolFlag(input.show_lightbox, 1),
    caption_length: intInRange(input.caption_length, "Caption length", 0, 600, 140),
    hover_caption_length: intInRange(input.hover_caption_length, "Hover caption length", 0, 600, 180),
    hide_media: stringList(input.hide_media, "Hidden media"),
    include_media: stringList(input.include_media, "Included media"),
    allow_hashtags: stringList(input.allow_hashtags, "Allowed hashtag"),
    block_hashtags: stringList(input.block_hashtags, "Blocked hashtag"),
    custom_css: optionalText(input.custom_css, "Custom CSS", 20000),
    custom_js: optionalText(input.custom_js, "Custom JavaScript", 20000),
    cache_minutes: intInRange(input.cache_minutes, "Cache minutes", 0, 1440, 60),
    status: oneOf(input.status, SOCIAL_FEED_STATUSES, "Status", "published"),
  };
}

export function validateItem(input: any, existingId?: number) {
  return {
    id: existingId ?? null,
    feed_id: socialId(input.feed_id, "Feed"),
    source_id: optionalSocialId(input.source_id, "Source"),
    remote_id: requiredText(input.remote_id, "Remote ID", 200),
    kind: oneOf(input.kind, ["image", "video", "carousel", "reel"] as const, "Media kind", "image"),
    media_url: optionalText(input.media_url, "Media URL", 2000),
    thumbnail_url: optionalText(input.thumbnail_url, "Thumbnail URL", 2000),
    video_url: optionalText(input.video_url, "Video URL", 2000),
    permalink: optionalText(input.permalink, "Permalink", 2000),
    caption: optionalText(input.caption, "Caption", 10000),
    alt_text: optionalText(input.alt_text, "Alt text", 500),
    likes: intInRange(input.likes, "Likes", 0, 100000000, 0),
    comments: intInRange(input.comments, "Comments", 0, 100000000, 0),
    timestamp: optionalText(input.timestamp, "Timestamp", 60),
    product_url: optionalText(input.product_url, "Product URL", 2000),
    product_price: optionalText(input.product_price, "Product price", 80),
    hidden: boolFlag(input.hidden, 0),
    position: intInRange(input.position, "Position", -100000, 100000, 0),
    extra: input.extra && typeof input.extra === "object" ? JSON.stringify(input.extra) : "{}",
  };
}
