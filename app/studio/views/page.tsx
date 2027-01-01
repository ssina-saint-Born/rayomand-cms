import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import ViewsAdmin from "@/components/admin/modeling/ViewsAdmin";

export const dynamic = "force-dynamic";

export default async function ViewsPage() {
  if (!hasRole(await currentUser(), "editor")) notFound();
  return <ViewsAdmin />;
}