import { ok, auth } from "@/lib/api";
import type { User } from "@/lib/types";
import { pendingItems } from "@/lib/modeling/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { user, res } = await auth("contributor");
  if (res) return res;
  return ok({ items: await pendingItems(user as User) });
}