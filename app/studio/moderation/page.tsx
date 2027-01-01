import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import ModerationAdmin from "@/components/admin/modeling/ModerationAdmin";

export const dynamic = "force-dynamic";

export default async function ModerationPage() {
  if (!hasRole(await currentUser(), "contributor")) notFound();
  return <ModerationAdmin />;
}
