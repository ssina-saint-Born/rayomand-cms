import { canViewEntity, getEntityAccessContext } from "./modeling/access";
import type { LayoutDefinition } from "./modeling/layouts";
import { getUrlContext } from "./languages";
import { isContentProtected } from "./post-password";
import { listPosts } from "./posts";
import type { Block, Post, User } from "./types";
import type { RelatedEntityType, ResolvedBlockLink, ResolvedBlockLinks } from "./structured-blocks";

export interface BlockReferenceContext {
  post: Pick<Post, "id" | "type" | "parent_id" | "lang">;
  viewer: User | null;
  currentLang: string;
  layouts?: LayoutDefinition[];
}

function collectBlocks(blocks: Block[], layouts: LayoutDefinition[], visited: Set<string>, output: Block[]): void {
  for (const block of blocks || []) {
    const attrs = block.attrs || {};
    if (block.type !== "layout" && block.type !== "section") {
      output.push(block);
      continue;
    }
    const id = Number(attrs.layout_id);
    const layout = (Number.isInteger(id) && id > 0 ? layouts.find((item) => item.id === id) : null)
      || layouts.find((item) => item.machine_name === attrs.machine_name);
    if (!layout) continue;
    const whole = `layout:${layout.id}`;
    const region = block.type === "section"
      ? layout.regions.find((item) => item.id === attrs.section_id)
        || layout.regions.find((item) => item.machine_name === attrs.section_machine_name)
      : null;
    if (block.type === "section" && !region) continue;
    const reference = region ? `${whole}:region:${region.id}` : whole;
    const repeated = region
      ? visited.has(reference) || visited.has(whole)
      : visited.has(whole) || [...visited].some((item) => item.startsWith(`${whole}:region:`));
    if (repeated) continue;
    const nextVisited = new Set(visited).add(reference);
    const nested = region ? region.blocks : layout.regions.flatMap((item) => item.blocks);
    collectBlocks(nested, layouts, nextVisited, output);
  }
}

async function resolveEntity(type: RelatedEntityType, id: number, viewer: User | null, currentLang: string): Promise<ResolvedBlockLink | null> {
  const context = await getEntityAccessContext("posts", id);
  const row = context.row;
  // Related rows are public recommendations: private/draft entities are never
  // exposed, even to an editor who could open them directly.
  if (!row || row.type !== type || row.status !== "publish" || !canViewEntity(viewer, context)) return null;
  if (await isContentProtected(id)) return null;
  const targetLang = String(row.lang || currentLang);
  const url = await getUrlContext(targetLang);
  return { title: String(row.title || ""), url: url.href(`/read/${encodeURIComponent(String(row.slug || ""))}`) };
}

async function resolveRelated(block: Block, context: BlockReferenceContext): Promise<Array<ResolvedBlockLink | null>> {
  const items = Array.isArray(block.attrs?.items) ? block.attrs.items : [];
  return Promise.all(items.map(async (item: any) => {
    const kind = item?.kind || (item?.entity_id != null ? "entity" : "link");
    if (kind !== "entity" || (item.entity_type !== "post" && item.entity_type !== "page") || !Number.isSafeInteger(item.entity_id) || item.entity_id <= 0) return null;
    return resolveEntity(item.entity_type, Number(item.entity_id), context.viewer, context.currentLang);
  }));
}

async function resolveSiblings(block: Block, context: BlockReferenceContext): Promise<ResolvedBlockLink[]> {
  const mode = block.attrs?.mode === "siblings" || block.attrs?.mode === "children"
    ? block.attrs.mode
    : context.post.type === "page" ? "children" : "siblings";
  const parent = mode === "children" ? context.post.id : Number(context.post.parent_id) || 0;
  const lang = context.post.lang || context.currentLang;
  const result = await listPosts({
    type: context.post.type,
    status: "publish",
    parent,
    lang,
    viewer: context.viewer,
    excludePasswordProtected: true,
    perPage: 100,
  });
  const url = await getUrlContext(lang);
  return result.items.filter((item) => item.id !== context.post.id).map((item) => ({
    title: item.title,
    url: url.href(`/read/${encodeURIComponent(item.slug)}`),
  }));
}

/** Resolve only public entity references; the renderer receives no private row data. */
export async function resolveBlockReferences(blocks: Block[], context: BlockReferenceContext): Promise<ResolvedBlockLinks> {
  const collected: Block[] = [];
  collectBlocks(blocks, context.layouts || [], new Set(), collected);
  const resolved: ResolvedBlockLinks = {};
  await Promise.all(collected.map(async (block) => {
    if (block.type === "related") resolved[block.id] = await resolveRelated(block, context);
    else if (block.type === "siblings") resolved[block.id] = await resolveSiblings(block, context);
  }));
  return resolved;
}
