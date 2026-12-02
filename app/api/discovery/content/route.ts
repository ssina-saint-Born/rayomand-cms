import { auth, fail, ok } from "@/lib/api";
import { readDiscoveryBody } from "@/lib/discovery/http";
import { analyzeDiscoveryContent } from "@/lib/discovery/analysis/analyzer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { res } = await auth("editor");
  if (res) return res;
  try {
    const body = await readDiscoveryBody(req, 300000);
    const content = String(body.content || "");
    if (!content.trim()) return fail("Content is required", 400);
    return ok(analyzeDiscoveryContent({
      title: String(body.title || ""), seo_title: String(body.seo_title || ""),
      meta_description: String(body.meta_description || ""), content,
      slug: String(body.slug || ""), permalink: String(body.permalink || ""),
      language: String(body.language || "en"), keyphrase: String(body.keyphrase || ""),
      related_keyphrases: Array.isArray(body.related_keyphrases) ? body.related_keyphrases.map(String).slice(0, 4) : [],
      synonyms: Array.isArray(body.synonyms) ? body.synonyms.map(String).slice(0, 20) : [],
      cornerstone: Boolean(body.cornerstone), image_count: Number(body.image_count) || 0,
    }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Unable to analyze content", 400);
  }
}
