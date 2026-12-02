import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import LayoutEditor from "@/components/admin/modeling/LayoutEditor";
import { getLayout } from "@/lib/modeling/layouts";

export const dynamic = "force-dynamic";

export default async function EditLayoutPage({ params }: { params: { id: string } }) {
  if (!hasRole(await currentUser(), "editor")) notFound();
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const layout = await getLayout(id);
  if (!layout) notFound();
  return <LayoutEditor key={layout.id} layout={layout}/>;
}
