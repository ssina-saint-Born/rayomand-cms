import { getDb, now } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { localizedPath } from "@/lib/languages";
import type { DiscoveryEntityKind } from "../types";

export async function recordDiscoverySlugRedirect(
  kind: Exclude<DiscoveryEntityKind, "user">,
  oldSlug: string,
  newSlug: string,
  lang: string,
  pathFor: (slug: string) => string,
  targetLang: string = lang,
): Promise<void> {
  if (!oldSlug || oldSlug === newSlug) return;
  const settings = await getSettings();
  const defaultLang = settings.default_language || "en";
  const origin = localizedPath(pathFor(oldSlug), lang || defaultLang, defaultLang, settings.hide_default !== false);
  const target = localizedPath(pathFor(newSlug), targetLang || lang || defaultLang, defaultLang, settings.hide_default !== false);
  const timestamp = now();
  await getDb().execute(
    `INSERT INTO ry_discovery_redirects
       (origin,target,format,status_code,query_policy,append_query,lang,priority,enabled,created_at,updated_at)
     VALUES ($1,$2,'exact',301,'preserve','',$3,0,1,$4,$4)
     ON CONFLICT (origin,format,lang) DO UPDATE SET
       target=EXCLUDED.target,status_code=301,enabled=1,updated_at=EXCLUDED.updated_at`,
    [origin, target, lang, timestamp],
  );
}
