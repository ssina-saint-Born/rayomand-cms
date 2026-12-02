import { safeWebUrl } from "@/lib/structured-blocks";
import { listRepresentations } from "../store";
import type { DiscoveryEntityKind, DiscoveryRepresentation } from "../types";

const URL_KEYS = new Set(["url", "contenturl", "thumbnailurl", "embedurl"]);

function representationUrl(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return safeWebUrl(value) || undefined;
}

function sanitize(value: unknown, key = ""): unknown {
  if (URL_KEYS.has(key.toLowerCase())) return representationUrl(value);
  if (key.toLowerCase() === "sameas") {
    const values = Array.isArray(value) ? value : [value];
    return values.map(representationUrl).filter(Boolean);
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, sanitize(child, childKey)]));
  }
  return value;
}

export async function applyEntityRepresentations(
  graph: Record<string, any>,
  kind: DiscoveryEntityKind | "site" | "location",
  id: number,
  canonical?: string,
  preloaded?: DiscoveryRepresentation[],
): Promise<Record<string, any>> {
  const representations = preloaded ?? await listRepresentations(kind, id);
  const pageUrl = canonical || graph["@graph"]?.find((node: Record<string, any>) => node["@type"] === "WebPage" || node["@type"] === "CollectionPage")?.url || "";
  const types: Record<string, string> = { organization: "Organization", local: "LocalBusiness", video: "VideoObject", news: "NewsArticle" };
  const extras = representations
    .filter((item) => item.enabled && item.entity_kind === kind && Number(item.entity_id) === id && types[item.kind])
    .map((item) => {
      const type = types[item.kind];
      const data = sanitize(item.data) as Record<string, unknown>;
      const explicitId = typeof data["@id"] === "string" ? safeWebUrl(data["@id"]) : "";
      return {
        ...data,
        "@type": type,
        "@id": explicitId || (pageUrl ? `${pageUrl.replace(/\/$/, "")}#${item.kind}` : undefined),
      };
    });
  return extras.length ? { ...graph, "@graph": [...(graph["@graph"] || []), ...extras] } : graph;
}
