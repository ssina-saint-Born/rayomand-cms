import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import WorkflowsAdmin from "@/components/admin/modeling/WorkflowsAdmin";

export const dynamic = "force-dynamic";

export default async function WorkflowsPage() {
  if (!hasRole(await currentUser(), "editor")) notFound();
  return <WorkflowsAdmin />;
}