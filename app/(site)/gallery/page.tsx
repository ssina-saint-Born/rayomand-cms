import Link from "next/link";
import { ensureSocialFeedDefaults, listFeeds } from "@/lib/social-feed/core";

export const dynamic = "force-dynamic";

export default async function GalleryIndexPage() {
  await ensureSocialFeedDefaults().catch(() => undefined);
  let feeds: any[] = [];
  try { feeds = await listFeeds(false); } catch { feeds = []; }
  return (
    <main className="rm-public-page mx-auto max-w-6xl px-4 py-10">
      <h1 className="text-3xl font-semibold text-rm-dark">Network Gallery</h1>
      <p className="text-rm-muted mt-2">Published media collections from connected sources.</p>
      {!feeds.length ? <p className="mt-6 text-rm-muted">No published galleries yet.</p> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 mt-6">
          {feeds.map((feed) => (
            <Link key={feed.id} href={`/gallery/${feed.slug}`} className="rm-admin-card hover:shadow-lg transition-shadow">
              <div className="ry-card-content">
                <h2 className="text-lg font-semibold text-rm-dark">{feed.title || feed.name}</h2>
                <p className="text-sm text-rm-muted mt-1 line-clamp-3">{feed.description || `${feed.layout} gallery`}</p>
                <p className="text-xs text-rm-muted mt-3">{feed.itemCount} media items</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
