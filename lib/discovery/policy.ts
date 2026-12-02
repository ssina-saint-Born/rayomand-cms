import type { DiscoveryDefaultKind, DiscoveryProfile, DiscoverySettings } from "./types";

export function defaultKindFor(kind: string, taxonomy = ""): DiscoveryDefaultKind {
  if (kind === "post" || kind === "page" || kind === "product" || kind === "user") return kind;
  if (taxonomy === "tag" || taxonomy === "product_tag") return "tag";
  return "category";
}

export function effectiveIndexPolicy(
  profile: Pick<DiscoveryProfile, "robots_index" | "robots_follow"> | null | undefined,
  kind: DiscoveryDefaultKind,
  settings: DiscoverySettings,
): { index: boolean; follow: boolean } {
  const fallback = settings.defaults[kind];
  const hasItemOverride = !!profile && (
    profile.robots_index !== "inherit" || profile.robots_follow === false
  );
  const robotsIndex = hasItemOverride && profile ? profile.robots_index : fallback.robots_index;
  return {
    index: robotsIndex !== "noindex",
    follow: hasItemOverride && profile ? profile.robots_follow : fallback.robots_follow,
  };
}
