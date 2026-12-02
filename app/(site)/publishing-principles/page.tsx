import { getDiscoverySettings } from "@/lib/discovery/settings";
import { getSettings } from "@/lib/options";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function PublishingPrinciples() {
  const [settings, discovery] = await Promise.all([getSettings(), getDiscoverySettings()]);
  if (!Object.values(discovery.organization.policies).some(Boolean)) notFound();
  const labels: Record<string, string> = {
    ethics: "Ethics", corrections: "Corrections", ownership: "Ownership", diversity: "Diversity",
    accessibility: "Accessibility", feedback: "Feedback", funding: "Funding",
  };
  return (
    <main className="rm-theme-article">
      <h1>Publishing principles</h1>
      <p>{settings.organization_name || settings.site_title}</p>
      <ul>{Object.entries(discovery.organization.policies).filter(([, url]) => url).map(([key, url]) => <li key={key}><a href={url} rel="noopener noreferrer">{labels[key] || key}</a></li>)}</ul>
    </main>
  );
}
