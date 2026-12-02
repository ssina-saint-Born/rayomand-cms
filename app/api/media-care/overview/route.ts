import { auth, ok } from "@/lib/api";
import { getImageSettings, getImageStats, lazyLoadAttributes } from "@/lib/image-optimizer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { res } = await auth("author");
  if (res) return res;
  const [settings, stats] = await Promise.all([getImageSettings(), getImageStats()]);
  return ok({ settings, stats, delivery: lazyLoadAttributes(settings) });
}
