import { getLanguages } from "@/lib/languages";
import { getSettings } from "@/lib/options";
import { listRedirects } from "./store";
import { getDiscoverySettings } from "./settings";
import type { DiscoveryRoutingMap } from "./redirects/resolve";

export async function getDiscoveryRoutingMap(): Promise<DiscoveryRoutingMap> {
  const [discovery, site, languages, redirects] = await Promise.all([
    getDiscoverySettings(), getSettings(), getLanguages(true), listRedirects(false),
  ]);
  return {
    version: Date.now(),
    enabled: discovery.enabled && discovery.redirects_enabled && Boolean(site.site_url),
    origin: site.site_url,
    default_language: site.default_language,
    languages: languages.map((language) => language.slug),
    rules: redirects.map((redirect) => ({
      id: redirect.id!, origin: redirect.origin, target: redirect.target, format: redirect.format,
      status_code: redirect.status_code, query_policy: redirect.query_policy, append_query: redirect.append_query,
      lang: redirect.lang, priority: redirect.priority,
    })),
  };
}
