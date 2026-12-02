import { assemblySitemapIndex } from "@/lib/assembly/sitemap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return new Response(await assemblySitemapIndex(), { headers: { "content-type": "application/xml; charset=utf-8" } });
}
