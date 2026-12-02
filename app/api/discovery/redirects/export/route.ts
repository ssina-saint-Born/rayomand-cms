import { auth } from "@/lib/api";
import { serializeDiscoveryCsv } from "@/lib/discovery/redirects/csv";
import { listRedirects } from "@/lib/discovery/store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("editor");
  if (res) return res;
  const csv = serializeDiscoveryCsv(await listRedirects());
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="discovery-redirects.csv"' } });
}
