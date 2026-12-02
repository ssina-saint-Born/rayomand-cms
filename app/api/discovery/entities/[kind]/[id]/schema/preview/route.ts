import { auth, fail, ok } from "@/lib/api";
import { absoluteDiscoveryUrl, getDiscoveryEntity } from "@/lib/discovery/entities";
import { resolveDiscoveryPageSeo } from "@/lib/discovery/metadata";
import { authorizeDiscoveryEntity, discoveryKind } from "@/lib/discovery/service";
import { applyProfileSchema, buildDiscoveryGraph } from "@/lib/discovery/structured-data/graph";
import { applySchemaBindings } from "@/lib/discovery/structured-data/bindings";
import { applyEntityRepresentations } from "@/lib/discovery/structured-data/representations";
import { discoveryId } from "@/lib/discovery/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { kind: string; id: string } }) {
  const { res, user } = await auth("contributor");
  if (res) return res;
  const kind = discoveryKind(params.kind);
  const id = discoveryId(params.id);
  if (!kind || !await authorizeDiscoveryEntity(user!, kind, id, "view")) return fail("Forbidden", 403);
  const entity = await getDiscoveryEntity(kind, id);
  if (!entity) return fail("Not found", 404);
  const seo = await resolveDiscoveryPageSeo({
    kind, id, title: entity.title, description: entity.content.replace(/<[^>]*>/g, " ").slice(0, 300),
    path: entity.path, image: entity.featured_image, locale: entity.language,
  });
  const base = buildDiscoveryGraph({
    origin: seo.origin, path: entity.path, canonical: seo.canonical || absoluteDiscoveryUrl(entity.path, seo.origin),
    title: seo.title, description: seo.description, image: seo.image, locale: entity.language,
    type: kind === "post" ? "article" : kind === "product" ? "product" : kind === "term" ? "collection" : "website",
    modifiedTime: entity.updated_at,
  }, seo.discovery, seo.site);
  const profiled = applyProfileSchema(base, seo.profile, seo.canonical);
  return ok(await applyEntityRepresentations(await applySchemaBindings(profiled, kind, id, seo.canonical), kind, id, seo.canonical));
}
