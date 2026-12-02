import { auth, ok } from "@/lib/api";
import { getDb } from "@/lib/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { res } = await auth("editor");
  if (res) return res;
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return ok({ days: [], referrers: [], total: 0 });
  const [days, referrers, total] = await Promise.all([
    getDb().many("SELECT bucket,SUM(count)::bigint AS count FROM ry_discovery_redirect_hits WHERE redirect_id=$1 GROUP BY bucket ORDER BY bucket DESC LIMIT 30", [id]),
    getDb().many("SELECT referrer_host,SUM(count)::bigint AS count FROM ry_discovery_redirect_hits WHERE redirect_id=$1 AND referrer_host<>'' GROUP BY referrer_host ORDER BY count DESC LIMIT 20", [id]),
    getDb().one("SELECT COALESCE(SUM(count),0)::bigint AS count FROM ry_discovery_redirect_hits WHERE redirect_id=$1", [id]),
  ]);
  return ok({ days, referrers, total: Number(total?.count || 0) });
}
