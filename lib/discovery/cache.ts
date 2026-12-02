import { revalidateTag } from "next/cache";

export function invalidateDiscovery(kind: "settings" | "entity" | "analysis" | "routing" | "sitemap" | "output" | "all", entity?: string): void {
  if (kind === "all") {
    for (const tag of ["discovery-settings", "discovery-routing", "discovery-sitemap", "discovery-output"]) revalidateTag(tag);
  } else revalidateTag(`discovery-${kind}`);
  if (entity) revalidateTag(`discovery-entity-${entity}`);
}
