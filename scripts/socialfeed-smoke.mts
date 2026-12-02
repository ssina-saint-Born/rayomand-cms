import pg from "pg";
import fs from "fs";
import crypto from "crypto";

const env = Object.fromEntries(
  fs.readFileSync(".env", "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
    const i = line.indexOf("=");
    return [line.slice(0, i), line.slice(i + 1)];
  }),
);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL || env.DATABASE_URL });
await db.connect();

let pass = 0, fail = 0;
const results: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) { pass++; results.push(`  PASS  ${name}`); }
  else { fail++; results.push(`  FAIL  ${name} ${detail}`); }
}

const { ensureSocialFeedDefaults, saveSource, saveFeed, listFeedItems, socialFeedAnalytics } = await import("../lib/social-feed/core.ts");
const { refreshFeed } = await import("../lib/social-feed/refresh.ts");
const { filterFeedItems } = await import("../lib/social-feed/core.ts");

await ensureSocialFeedDefaults();
const settings = await db.query("SELECT key FROM ry_socialfeeds_settings ORDER BY key");
check("default settings seeded", settings.rowCount >= 4, String(settings.rowCount));

const suffix = crypto.randomBytes(4).toString("hex");
const source = await saveSource({ label: `Test Source ${suffix}`, handle: `studio_${suffix}`, kind: "profile" });
check("source saved", !!source?.id && source.label === `Test Source ${suffix}`, JSON.stringify(source));

const feed = await saveFeed({
  name: `Test Gallery ${suffix}`,
  slug: `test-gallery-${suffix}`,
  source_id: source.id,
  kind: "profile",
  layout: "grid",
  theme: "light",
  columns: 3,
  limit_count: 12,
  hide_media: [],
  include_media: [],
  allow_hashtags: ["studio"],
  block_hashtags: [],
  status: "published",
});
check("feed saved with settings", !!feed?.id && feed.columns === 3 && feed.status === "published", JSON.stringify(feed));

const refresh = await refreshFeed(Number(feed.id));
check("refresh inserted media", refresh.inserted > 0, JSON.stringify(refresh));
const items = await listFeedItems(Number(feed.id));
check("media items stored", items.length === refresh.inserted, `${items.length} vs ${refresh.inserted}`);
const filtered = filterFeedItems(feed, items);
check("hashtag allow list filters media", filtered.length > 0 && filtered.length <= items.length, `${filtered.length}/${items.length}`);
const blocked = filterFeedItems({ ...feed, allow_hashtags: JSON.stringify(["nomatch_xyz"]) }, items);
check("non-matching allow list yields no media", blocked.length === 0, String(blocked.length));

const hidden = items[0];
await db.query("UPDATE ry_socialfeeds_items SET hidden=1 WHERE id=$1", [hidden.id]);
const afterHide = filterFeedItems(feed, await listFeedItems(Number(feed.id)));
check("moderation hides item", !afterHide.some((item: any) => Number(item.id) === Number(hidden.id)), String(afterHide.length));

const analytics = await socialFeedAnalytics();
check("analytics counts feed and items", analytics.feeds >= 1 && analytics.items >= items.length, JSON.stringify(analytics));

const duplicateSlug = await saveFeed({ name: `Duplicate ${suffix}`, slug: feed.slug }).then(() => true).catch(() => false);
check("duplicate slug rejected", duplicateSlug === false);
const invalid = await saveFeed({ name: "x", slug: `bad slug ${suffix}` }).then(() => true).catch(() => false);
check("invalid slug rejected", invalid === false);

await db.query("DELETE FROM ry_socialfeeds_feeds WHERE slug=$1", [feed.slug]);
await db.query("DELETE FROM ry_socialfeeds_sources WHERE id=$1", [source.id]);
await db.end();
console.log(results.join("\n"));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
