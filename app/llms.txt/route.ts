import { getDiscoveryCatalog } from "@/lib/discovery/outputs/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const catalog = await getDiscoveryCatalog();
  if (!catalog.origin || !catalog.settings.enabled || !catalog.settings.llms_enabled) return new Response("Not found", { status: 404 });
  const lines = [
    `# ${catalog.siteTitle.replace(/[\r\n]+/g, " ")}`,
    "",
    ...catalog.entries.map((entry) => `- [${entry.title.replace(/[\r\n]+/g, " ")}](${entry.url})${entry.description ? `: ${entry.description.replace(/[\r\n]+/g, " ")}` : ""}`),
  ];
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60, s-maxage=300" } });
}
