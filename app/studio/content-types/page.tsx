import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import ContentTypesAdmin from "@/components/admin/modeling/ContentTypesAdmin";

export const dynamic = "force-dynamic";

export default async function ContentTypesPage() {
  if (!hasRole(await currentUser(), "editor")) notFound();
  return <ContentTypesAdmin />;
}