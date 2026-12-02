export type Role =
  | "administrator"
  | "editor"
  | "author"
  | "contributor"
  | "subscriber"
  | "customer";

export type PostStatus =
  | "publish"
  | "draft"
  | "pending"
  | "private"
  | "future"
  | "trash";

export type PostType = "post" | "page";

export interface User {
  id: number;
  username: string;
  email: string | null;
  display_name: string;
  role: Role;
  bio: string;
  created_at: string;
}

export interface Block {
  id: string;
  type: string;
  attrs: Record<string, any>;
}

export interface FaqItem {
  question: string;
  answer: string;
}

export interface HowToStep {
  title: string;
  text: string;
  image: string;
}

export interface RelatedContentItem {
  kind?: "entity" | "link";
  entity_type?: "post" | "page";
  entity_id?: number | null;
  title?: string;
  url?: string;
}

export interface LocationBlockAttrs {
  name: string;
  address: string;
  locality: string;
  region: string;
  postal_code: string;
  country: string;
  latitude: string;
  longitude: string;
}

export interface PostSeoMeta {
  seo_title?: string;
  seo_description?: string;
  seo_canonical?: string;
  seo_image?: string;
  seo_noindex?: string;
}

export interface Post {
  id: number;
  type: PostType;
  title: string;
  slug: string;
  content: Block[];
  excerpt: string;
  status: PostStatus;
  author_id: number;
  parent_id: number;
  featured_media_id: number | null;
  comment_status: "open" | "closed";
  sticky: number;
  format: string;
  menu_order: number;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  // Multilingual. `lang` is the content-language slug; `translation_id` is the
  // group shared by every translation of this logical post.
  lang?: string;
  translation_id?: number;
  // joined helpers
  author?: User;
  categories?: Term[];
  tags?: Term[];
  featured_media?: Media | null;
  content_type_id?: number | null;
  moderation?: { workflow_id: number; state: string; working_revision_id: number | null };
  comment_count?: number;
  seo?: PostSeoMeta;
}

export interface Term {
  id: number;
  taxonomy: "category" | "tag";
  name: string;
  slug: string;
  description: string;
  parent_id: number;
  count?: number;
  lang?: string;
  translation_id?: number;
}

export interface Comment {
  id: number;
  post_id: number;
  user_id: number | null;
  author_name: string;
  author_email: string;
  author_url: string;
  content: string;
  status: "approved" | "pending" | "spam" | "trash";
  parent_id: number;
  created_at: string;
  post_title?: string;
}

export interface Media {
  id: number;
  filename: string;
  stored_name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string;
  caption: string;
  title: string;
  uploaded_by: number | null;
  visibility: "public" | "private";
  access_role: Role;
  created_at: string;
  url?: string;
  lang?: string;
  translation_id?: number;
}

export interface Menu {
  id: number;
  name: string;
  location: string;
  items?: MenuItem[];
}

export interface MenuItem {
  id: number;
  menu_id: number;
  label: string;
  url: string;
  type: "custom" | "page" | "post" | "category";
  object_id: number | null;
  parent_id: number;
  position: number;
}

export const ROLES: { value: Role; label: string }[] = [
  { value: "administrator", label: "Administrator" },
  { value: "editor", label: "Editor" },
  { value: "author", label: "Author" },
  { value: "contributor", label: "Contributor" },
  { value: "subscriber", label: "Subscriber" },
  { value: "customer", label: "Customer" },
];

export const ROLE_RANK: Record<Role, number> = {
  administrator: 5,
  editor: 4,
  author: 3,
  contributor: 2,
  subscriber: 1,
  customer: 1,
};