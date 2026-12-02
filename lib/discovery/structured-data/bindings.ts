import { listSchemaBindings, listSchemaTemplates } from "../store";
import type { DiscoveryEntityKind, DiscoverySchemaBinding, DiscoverySchemaTemplate } from "../types";

export interface SchemaBindingContext {
  bindings: DiscoverySchemaBinding[];
  templates: DiscoverySchemaTemplate[];
}

export async function applySchemaBindings(
  graph: Record<string, any>,
  kind: DiscoveryEntityKind,
  id: number,
  canonical?: string,
  context?: SchemaBindingContext,
): Promise<Record<string, any>> {
  const [bindings, templates] = context
    ? [context.bindings.filter((binding) => binding.entity_kind === kind && Number(binding.entity_id) === id), context.templates]
    : await Promise.all([
      listSchemaBindings(kind, id),
      listSchemaTemplates(),
    ]);
  const templateById = new Map(templates.map((template) => [Number(template.id), template]));
  const pageUrl = canonical || graph["@graph"]?.find(
    (node: Record<string, any>) => node["@type"] === "WebPage" || node["@type"] === "CollectionPage",
  )?.url || "";
  const extras: Record<string, any>[] = [];
  for (const binding of bindings) {
    if (!binding.enabled) continue;
    const template = binding.template_id ? templateById.get(Number(binding.template_id)) : undefined;
    if (binding.template_id && (!template || !template.enabled)) continue;
    const schemaType = binding.schema_type || template?.schema_type || "";
    if (!schemaType) continue;
    const extra: Record<string, any> = {
      "@type": schemaType,
      ...(template?.template || {}),
      ...binding.properties,
    };
    if (!extra["@id"] && pageUrl) {
      const fragment = template?.machine_name || schemaType;
      extra["@id"] = `${pageUrl.replace(/\/$/, "")}#${fragment.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
    }
    extras.push(extra);
  }
  return extras.length ? { ...graph, "@graph": [...(graph["@graph"] || []), ...extras] } : graph;
}
