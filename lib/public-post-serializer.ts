import { blocksToPlainText } from "@/lib/blocks";
import { canViewMedia } from "@/lib/media";
import { redactRelatedEntityRows, type ResolvedBlockLinks } from "@/lib/structured-blocks";
import type { Post, User } from "@/lib/types";

export interface PublicTermRef {
  slug: string;
  name: string;
}

export interface PublicPostBase {
  id: number;
  slug: string;
  title: string;
  published_at: Post["published_at"];
  updated_at: string;
  categories: PublicTermRef[];
  tags: PublicTermRef[];
  featured_image: string | null;
}

export interface PublicPostSummary extends PublicPostBase {
  excerpt: string;
  url: string;
  author: { name: string; username: string } | null;
}

export interface PublicPostDetail extends PublicPostBase {
  type: Post["type"];
  excerpt: string;
  blocks: Post["content"];
  resolved_links: ResolvedBlockLinks;
  html: null;
  author: { name: string; username: string; bio: string } | null;
}

function serializePublicPostBase(post: Post, viewer: User | null = null): PublicPostBase {
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    published_at: post.published_at,
    updated_at: post.updated_at,
    categories: (post.categories || []).map((c) => ({ slug: c.slug, name: c.name })),
    tags: (post.tags || []).map((t) => ({ slug: t.slug, name: t.name })),
    featured_image: post.featured_media && canViewMedia(viewer, post.featured_media)
      ? post.featured_media.url || null
      : null,
  };
}

export function serializePublicPostSummary(
  post: Post,
  viewer: User | null = null,
  opts?: { redactContent?: boolean },
): PublicPostSummary {
  const base = serializePublicPostBase(post, viewer);
  const redact = opts?.redactContent === true;
  return {
    ...base,
    featured_image: redact ? null : base.featured_image,
    excerpt: redact ? "" : (post.excerpt || blocksToPlainText(post.content).slice(0, 240)),
    url: `/read/${post.slug}`,
    author: post.author ? { name: post.author.display_name, username: post.author.username } : null,
  };
}

export function serializePublicPostDetail(
  post: Post,
  resolvedLinks: ResolvedBlockLinks,
  viewer: User | null = null,
): PublicPostDetail {
  return {
    ...serializePublicPostBase(post, viewer),
    type: post.type,
    excerpt: post.excerpt,
    blocks: redactRelatedEntityRows(post.content),
    resolved_links: resolvedLinks,
    html: null,
    author: post.author
      ? { name: post.author.display_name, username: post.author.username, bio: post.author.bio }
      : null,
  };
}
