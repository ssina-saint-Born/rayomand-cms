import { getTranslator } from "@/lib/i18n-server";
import AssemblySearch from "@/components/assembly/AssemblySearch";

export const dynamic = "force-dynamic";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; tag?: string }> }) {
  const params = await searchParams;
  const tr = getTranslator();
  return (
    <div data-testid="assembly-search-page">
      <div className="ry-assembly-intro"><h1>{tr("Search")}</h1></div>
      <AssemblySearch initialQuery={params.q || ""} initialTag={params.tag || ""} />
    </div>
  );
}
