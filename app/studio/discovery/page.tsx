import { notFound } from "next/navigation";
import { currentUser, hasRole } from "@/lib/auth";
import DiscoveryStudio from "@/components/discovery/DiscoveryStudio";

export const dynamic = "force-dynamic";

export default async function SearchIntelligencePage() {
  if (!hasRole(await currentUser(), "author")) notFound();
  return <DiscoveryStudio />;
}
