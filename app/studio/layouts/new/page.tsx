import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import LayoutEditor from "@/components/admin/modeling/LayoutEditor";

export const dynamic = "force-dynamic";

export default async function NewLayoutPage() {
  if (!hasRole(await currentUser(), "editor")) notFound();
  return <LayoutEditor/>;
}
