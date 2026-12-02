import { assemblyFeed } from "@/lib/assembly/sitemap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return new Response(await assemblyFeed(), { headers: { "content-type": "application/rss+xml; charset=utf-8" } });
}
