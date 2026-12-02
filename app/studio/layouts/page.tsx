import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import LayoutsAdmin from "@/components/admin/modeling/LayoutsAdmin";

export const dynamic = "force-dynamic";

export default async function LayoutsPage() {
  if (!hasRole(await currentUser(), "editor")) notFound();
  return <LayoutsAdmin/>;
}
