export type DiscoveryEntityKind = "post" | "page" | "product" | "term" | "user";

export interface DiscoveryProfile {
  id?: number;
  entity_kind: DiscoveryEntityKind;
  entity_id: number;
  seo_title: string;
  meta_description: string;
  canonical_url: string;
  breadcrumb_title: string;
  social_title: string;
  social_description: string;
  social_image: string;
  twitter_title: string;
  twitter_description: string;
  twitter_image: string;
  robots_index: "inherit" | "index" | "noindex";
  robots_follow: boolean;
  robots_advanced: {
    noimageindex?: boolean;
    noarchive?: boolean;
    nosnippet?: boolean;
    max_snippet?: number;
    max_video_preview?: number;
    max_image_preview?: "large" | "none" | number;
  };
  cornerstone: boolean;
  stale_after_days: number;
  schema_type: string;
  schema_json: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export type DiscoveryProfilePatch = Partial<Omit<DiscoveryProfile, "id" | "entity_kind" | "entity_id" | "created_at" | "updated_at">>;

export interface DiscoveryKeyphrase {
  id?: number;
  entity_kind: DiscoveryEntityKind;
  entity_id: number;
  phrase: string;
  position: number;
  related_to?: number | null;
  synonyms: string[];
  score?: number | null;
}

export interface DiscoveryPerson {
  user_id: number;
  honorific: string;
  job_title: string;
  employer: string;
  same_as: string[];
  knows_about: string[];
  awards: string[];
  languages: string[];
  birth_date: string;
  gender: string;
}

export interface DiscoverySchemaTemplate {
  id?: number;
  machine_name: string;
  label: string;
  schema_type: string;
  template: Record<string, unknown>;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface DiscoverySchemaBinding {
  id?: number;
  entity_kind: DiscoveryEntityKind;
  entity_id: number;
  template_id?: number | null;
  schema_type: string;
  properties: Record<string, unknown>;
  priority: number;
  enabled: boolean;
}

export interface DiscoveryRedirect {
  id?: number;
  origin: string;
  target: string;
  format: "exact" | "regex";
  status_code: 301 | 302 | 307 | 410 | 451;
  query_policy: "preserve" | "drop" | "append";
  append_query: string;
  lang: string;
  priority: number;
  enabled: boolean;
  hits: number;
  last_hit_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface DiscoveryWatcher {
  id?: number;
  name: string;
  url: string;
  method: "GET" | "HEAD";
  expected_status: number;
  interval_seconds: number;
  enabled: boolean;
  last_status?: number | null;
  last_latency_ms?: number | null;
  last_error: string;
  last_checked_at?: string | null;
  next_check_at: string;
}

export interface DiscoveryRepresentation {
  id?: number;
  entity_kind: "site" | "post" | "page" | "product" | "term" | "location";
  entity_id: number;
  kind: "organization" | "local" | "video" | "news";
  data: Record<string, any>;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface DiscoveryConnection {
  id?: number;
  name: string;
  kind: "keywords" | "ranking" | "search_console" | "analytics" | "pagespeed" | "mastodon" | "algolia" | "custom";
  base_url: string;
  api_key?: string;
  headers: Record<string, string>;
  config: Record<string, any>;
  enabled: boolean;
  last_used_at?: string | null;
  has_key?: boolean;
}

export interface DiscoveryPlan {
  id?: number;
  title: string;
  brief: string;
  lang: string;
  status: "draft" | "ready" | "archived";
  target_date?: string | null;
  items: Array<{
    title: string;
    intent: string;
    primary_keyphrase: string;
    supporting_keyphrases: string[];
    outline: string[];
    internal_links: string[];
  }>;
  created_by?: number | null;
  created_at?: string;
  updated_at?: string;
}

export interface DiscoveryJob {
  id: number;
  kind: string;
  payload: Record<string, any>;
  status: "queued" | "running" | "completed" | "failed";
  attempts: number;
  max_attempts: number;
  lease_until?: string | null;
  lease_token?: string;
  next_run_at: string;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export type DiscoveryAssessmentSeverity = "good" | "ok" | "bad" | "unavailable";

export interface DiscoveryAssessment {
  id: string;
  group: "seo" | "readability" | "content" | "technical";
  label: string;
  severity: DiscoveryAssessmentSeverity;
  score: number;
  max_score: number;
  message: string;
  details?: Record<string, any>;
}

export interface DiscoveryAnalysisResult {
  version: string;
  score: number;
  seo_score: number;
  content_score: number;
  readability_score: number;
  inclusive_score: number;
  title_score: number;
  description_score: number;
  rank: "unavailable" | "needs-improvement" | "ok" | "good";
  keyphrases: Array<{ phrase: string; score: number; rank: DiscoveryAnalysisResult["rank"] }>;
  assessments: DiscoveryAssessment[];
  metrics: {
    words: number;
    characters: number;
    paragraphs: number;
    sentences: number;
    headings: number;
    h1_count: number;
    images: number;
    internal_links: number;
    external_links: number;
    reading_minutes: number;
    passive_sentences: number;
    transition_sentences: number;
    long_sentences: number;
    complex_words: number;
    complex_percentage: number;
    consecutive_sentence_groups: number;
    language: string;
  };
  preview: {
    mobile: {
      title: string;
      description: string;
      url: string;
    };
    desktop: {
      title: string;
      description: string;
      url: string;
    };
    social: {
      facebook: { title: string; description: string; url: string; image: string };
      twitter: { title: string; description: string; url: string; image: string; card: string };
    };
  };
}

export interface DiscoveryAnalyzeInput {
  title?: string;
  seo_title?: string;
  meta_description?: string;
  content: string;
  slug?: string;
  url?: string;
  permalink?: string;
  locale?: string;
  language?: string;
  keyphrase?: string;
  related_keyphrases?: string[];
  synonyms?: string[];
  used_keyphrase_counts?: Record<string, number>;
  used_keyphrase_details?: Array<{ phrase: string; count: number; id?: number }>;
  social_title?: string;
  social_description?: string;
  social_image?: string;
  twitter_title?: string;
  twitter_description?: string;
  twitter_image?: string;
  alignment?: "left" | "right" | "center" | "justify";
  supported_locales?: string[];
  cornerstone?: boolean;
  image_count?: number;
  internal_links?: number;
  external_links?: number;
  competitor_links?: number;
  noindex?: boolean;
  entity_type?: "post" | "page" | "product" | "term";
  product_sku?: string;
  product_identifier?: string;
}

export interface DiscoveryBotPolicy {
  search: "allow" | "block";
  rest: "allow" | "block";
  adsbot: "allow" | "block";
  google_extended: "allow" | "block";
  gptbot: "allow" | "block";
  ccbot: "allow" | "block";
}

export type DiscoveryDefaultKind = "post" | "page" | "product" | "category" | "tag" | "user";
export interface DiscoveryIndexDefault {
  robots_index: "inherit" | "index" | "noindex";
  robots_follow: boolean;
}

export interface DiscoverySettings {
  enabled: boolean;
  defaults: Record<DiscoveryDefaultKind, DiscoveryIndexDefault>;
  redirects_enabled: boolean;
  llms_enabled: boolean;
  schema_aggregation_enabled: boolean;
  news_enabled: boolean;
  video_enabled: boolean;
  /** Exclude the shop section from the sitemap and its public URLs. */
  shop_in_sitemap: boolean;
  inspector_enabled: boolean;
  indexnow_enabled: boolean;
  indexnow_key: string;
  sitemap_page_size: number;
  site_representation: "organization" | "person" | "both";
  person_user_id: number;
  organization: {
    name: string;
    legal_name: string;
    mastodon: string;
    url: string;
    logo: string;
    contact_email: string;
    contact_phone: string;
    address: string;
    locality: string;
    region: string;
    postal_code: string;
    country: string;
    tax_id: string;
    founding_date: string;
    founders: string[];
    employees: string[];
    identifiers: Array<{ property_id: string; value: string }>;
    policies: {
      ethics: string;
      corrections: string;
      ownership: string;
      diversity: string;
      accessibility: string;
      feedback: string;
      funding: string;
    };
  };
  robots: {
    max_snippet: number;
    max_video_preview: number;
    max_image_preview: "large" | "none" | number;
    bots: DiscoveryBotPolicy;
  };
  analysis: {
    locale: string;
    target_words: number;
    cornerstone_target_words: number;
    meta_description_target: number;
    meta_description_max: number;
    max_keyphrase_words: number;
  };
  ai: {
    enabled: boolean;
    translation_service_id: number;
    daily_limit: number;
    max_content_characters: number;
  };
  webhooks: Array<{
    id: string;
    label: string;
    url: string;
    events: string[];
    enabled: boolean;
  }>;
}

export const DISCOVERY_SETTINGS_DEFAULTS: DiscoverySettings = {
  enabled: true,
  defaults: {
    post: { robots_index: "inherit", robots_follow: true },
    page: { robots_index: "inherit", robots_follow: true },
    product: { robots_index: "inherit", robots_follow: true },
    category: { robots_index: "inherit", robots_follow: true },
    tag: { robots_index: "inherit", robots_follow: true },
    user: { robots_index: "inherit", robots_follow: true },
  },
  redirects_enabled: true,
  llms_enabled: false,
  schema_aggregation_enabled: false,
  news_enabled: true,
  video_enabled: true,
  shop_in_sitemap: true,
  inspector_enabled: false,
  indexnow_enabled: true,
  indexnow_key: "",
  sitemap_page_size: 1000,
  site_representation: "organization",
  person_user_id: 0,
  organization: {
    name: "",
    legal_name: "",
    mastodon: "",
    url: "",
    logo: "",
    contact_email: "",
    contact_phone: "",
    address: "",
    locality: "",
    region: "",
    postal_code: "",
    country: "",
    tax_id: "",
    founding_date: "",
    founders: [],
    employees: [],
    identifiers: [],
    policies: { ethics: "", corrections: "", ownership: "", diversity: "", accessibility: "", feedback: "", funding: "" },
  },
  robots: {
    max_snippet: -1,
    max_video_preview: -1,
    max_image_preview: "large",
    bots: { search: "allow", rest: "allow", adsbot: "allow", google_extended: "allow", gptbot: "allow", ccbot: "allow" },
  },
  analysis: {
    locale: "en",
    target_words: 300,
    cornerstone_target_words: 900,
    meta_description_target: 120,
    meta_description_max: 156,
    max_keyphrase_words: 4,
  },
  ai: { enabled: true, translation_service_id: 0, daily_limit: 20, max_content_characters: 20000 },
  webhooks: [],
};
