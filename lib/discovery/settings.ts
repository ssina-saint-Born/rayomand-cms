import { randomBytes } from "node:crypto";
import { getDb, now } from "@/lib/db";
import { revalidateTag } from "next/cache";
import { DISCOVERY_SETTINGS_DEFAULTS, type DiscoveryDefaultKind, type DiscoverySettings } from "./types";

function deepMerge(base: any, patch: any): any {
  if (Array.isArray(base)) return Array.isArray(patch) ? patch : base;
  if (base && typeof base === "object") {
    const output: Record<string, any> = { ...base };
    if (patch && typeof patch === "object") {
      for (const [key, value] of Object.entries(patch)) output[key] = deepMerge(output[key], value);
    }
    return output;
  }
  return patch === undefined ? base : patch;
}

export function generateDiscoveryKey(): string {
  return randomBytes(16).toString("hex");
}

function normalizeSettings(value: any): DiscoverySettings {
  const merged = deepMerge(DISCOVERY_SETTINGS_DEFAULTS, value ?? {}) as DiscoverySettings;
  merged.sitemap_page_size = Math.max(100, Math.min(5000, Number(merged.sitemap_page_size) || 1000));
  for (const kind of Object.keys(DISCOVERY_SETTINGS_DEFAULTS.defaults) as DiscoveryDefaultKind[]) {
    const value = merged.defaults?.[kind] || DISCOVERY_SETTINGS_DEFAULTS.defaults[kind];
    merged.defaults[kind] = {
      robots_index: ["inherit", "index", "noindex"].includes(value.robots_index) ? value.robots_index : "inherit",
      robots_follow: value.robots_follow !== false,
    };
  }
  merged.ai.daily_limit = Math.max(1, Math.min(1000, Number(merged.ai.daily_limit) || 20));
  merged.ai.max_content_characters = Math.max(150, Math.min(100000, Number(merged.ai.max_content_characters) || 20000));
  merged.analysis.target_words = Math.max(30, Math.min(5000, Number(merged.analysis.target_words) || 300));
  merged.analysis.cornerstone_target_words = Math.max(100, Math.min(20000, Number(merged.analysis.cornerstone_target_words) || 900));
  merged.analysis.meta_description_target = Math.max(40, Math.min(180, Number(merged.analysis.meta_description_target) || 120));
  merged.analysis.meta_description_max = Math.max(100, Math.min(320, Number(merged.analysis.meta_description_max) || 156));
  merged.analysis.max_keyphrase_words = Math.max(1, Math.min(10, Number(merged.analysis.max_keyphrase_words) || 4));
  merged.person_user_id = Math.max(0, Number(merged.person_user_id) || 0);
  merged.organization.mastodon = /^https:\/\/[^\s]+$/i.test(merged.organization?.mastodon || "") ? merged.organization.mastodon.trim() : "";
  merged.robots.max_snippet = Math.max(-1, Math.min(10000, Number(merged.robots.max_snippet) || -1));
  merged.robots.max_video_preview = Math.max(-1, Math.min(10000, Number(merged.robots.max_video_preview) || -1));
  if (merged.robots.max_image_preview !== "large" && merged.robots.max_image_preview !== "none") {
    merged.robots.max_image_preview = Math.max(0, Number(merged.robots.max_image_preview) || 0);
  }
  merged.webhooks = (merged.webhooks ?? []).slice(0, 20).map((hook, index) => ({
    id: String(hook.id || `hook-${index + 1}`),
    label: String(hook.label || "").slice(0, 120),
    url: String(hook.url || "").slice(0, 2048),
    events: Array.isArray(hook.events) ? hook.events.filter((event) => typeof event === "string").slice(0, 20) : [],
    enabled: Boolean(hook.enabled),
  }));
  return merged;
}

export async function getDiscoverySettings(): Promise<DiscoverySettings> {
  const row = await getDb().one("SELECT config FROM ry_discovery_settings WHERE id=1");
  let stored: any = {};
  if (row?.config) {
    if (typeof row.config === "string") {
      try { stored = JSON.parse(row.config); } catch { stored = {}; }
    } else stored = row.config;
  }
  return normalizeSettings(stored);
}

export async function saveDiscoverySettings(patch: Partial<DiscoverySettings>): Promise<DiscoverySettings> {
  const current = await getDiscoverySettings();
  const next = normalizeSettings(deepMerge(current, patch));
  if (next.indexnow_enabled && !/^[a-zA-Z0-9_-]{16,64}$/.test(next.indexnow_key)) next.indexnow_key = generateDiscoveryKey();
  const timestamp = now();
  await getDb().execute(
    `INSERT INTO ry_discovery_settings (id,config,updated_at) VALUES (1,$1::jsonb,$2)
     ON CONFLICT (id) DO UPDATE SET config=EXCLUDED.config,updated_at=EXCLUDED.updated_at`,
    JSON.stringify(next), timestamp,
  );
  revalidateTag("discovery-settings");
  revalidateTag("discovery-routing");
  revalidateTag("discovery-sitemap");
  revalidateTag("discovery-output");
  return next;
}
