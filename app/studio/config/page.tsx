import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import ConfigAdmin from "@/components/admin/modeling/ConfigAdmin";

export const dynamic = "force-dynamic";

export default async function ConfigPage() {
  if (!hasRole(await currentUser(), "administrator")) notFound();
  return <ConfigAdmin />;
}