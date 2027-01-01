import { getDiscoveryCatalog, type DiscoveryIndexEntry } from "@/lib/discovery/outputs/catalog";
import { applyProfileSchema, buildDiscoveryGraph } from "@/lib/discovery/structured-data/graph";
import { applySchemaBindings } from "@/lib/discovery/structured-data/bindings";
import { applyEntityRepresentations } from "@/lib/discovery/structured-data/representations";
import { getPerson, listAllSchemaBindings, listRepresentations, listSchemaTemplates } from "@/lib/discovery/store";
import { getSettings } from "@/lib/options";
import type { DiscoveryEntityKind } from "@/lib/discovery/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const [catalog, site] = await Promise.all([getDiscoveryCatalog(), getSettings()]);
  if (!catalog.origin || !catalog.settings.enabled || !catalog.settings.schema_aggregation_enabled) return Response.json({ error: "Not found" }, { status: 404 });
  const [person, bindings, templates, representations] = await Promise.all([
    catalog.settings.person_user_id ? getPerson(catalog.settings.person_user_id) : null,
    listAllSchemaBindings(), listSchemaTemplates(), listRepresentations(),
  ]);
  const bindingContext = { bindings, templates };
  const items = await Promise.all(catalog.entries.filter((entry): entry is DiscoveryIndexEntry & { kind: DiscoveryEntityKind } => entry.kind !== "static").map(async (entry) => {
    const type = entry.kind === "post" ? "article" : entry.kind === "product" ? "product" : entry.kind === "term" ? "collection" : "website";
    const profile = catalog.profiles.get(`${entry.kind}:${entry.id}`) || null;
    const profiled = applyProfileSchema(buildDiscoveryGraph({
      origin: catalog.origin, path: entry.path, canonical: entry.url, title: entry.title,
      description: entry.description, image: entry.images[0]?.url, locale: entry.locale,
      type, publishedTime: entry.published, modifiedTime: entry.modified,
      breadcrumbs: [{ name: catalog.siteTitle, path: "/" }, { name: entry.title, path: entry.path }],
      blocks: entry.blocks, product: entry.product, personName: entry.title, person,
    }, catalog.settings, site), profile, entry.url);
    const graph = await applyEntityRepresentations(await applySchemaBindings(profiled, entry.kind, entry.id, entry.url, bindingContext), entry.kind, entry.id, entry.url, representations);
    return { url: entry.url, graph };
  }));
  return Response.json({ generatedAt: new Date().toISOString(), site: catalog.siteTitle, items }, {
    headers: { "content-type": "application/ld+json; charset=utf-8", "x-robots-tag": "noindex, follow", "cache-control": "public, max-age=60, s-maxage=300" },
  });
}
