import { assemblySitemap } from "@/lib/assembly/sitemap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ type: string }> }) {
  const { type } = await params;
  if (!["forums", "topics", "members"].includes(type)) return new Response("Not found", { status: 404 });
  return new Response(await assemblySitemap(type as any), { headers: { "content-type": "application/xml; charset=utf-8" } });
}
