import { ok, fail, readBody } from "@/lib/api";
import { requireFeedManager, socialFailure } from "@/lib/social-feed/api-guard";
import {
  allSocialSettings, deleteFeed, deleteFeedItem, deleteSource, duplicateFeed, getFeed, getFeedItem,
  listFeedItems, listFeeds, listSources, refreshLog, reorderFeedItems, saveFeed, saveFeedItem,
  saveSocialSettings, saveSource, setItemHidden, socialFeedAnalytics,
} from "@/lib/social-feed/core";
import { refreshAllFeeds, refreshFeed } from "@/lib/social-feed/refresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "overview";
  const gate = await requireFeedManager();
  if (gate.res) return gate.res;
  try {
    if (view === "settings") return ok(await allSocialSettings());
    if (view === "overview") {
      const [feeds, sources, analytics] = await Promise.all([listFeeds(), listSources(), socialFeedAnalytics()]);
      return ok({ feeds, sources, analytics });
    }
    if (view === "feeds") {
      const feedId = Number(url.searchParams.get("id"));
      if (feedId) {
        const feed = await getFeed(feedId);
        if (!feed) return fail("Feed not found", 404);
        return ok({ feed, items: await listFeedItems(feedId) });
      }
      return ok(await listFeeds());
    }
    if (view === "items") return ok(await listFeedItems(Number(url.searchParams.get("feedId"))));
    if (view === "item") {
      const item = await getFeedItem(Number(url.searchParams.get("id")));
      if (!item) return fail("Item not found", 404);
      return ok(item);
    }
    if (view === "sources") return ok(await listSources());
    if (view === "log") return ok(await refreshLog(Number(url.searchParams.get("feedId")) || undefined));
    if (view === "analytics") return ok(await socialFeedAnalytics());
    return fail("Unknown view", 400);
  } catch (error) {
    return socialFailure(error);
  }
}

export async function POST(req: Request) {
  const body = await readBody(req);
  const action = String(body.action || "");
  const gate = await requireFeedManager();
  if (gate.res) return gate.res;
  try {
    if (action === "save-settings") return ok(await saveSocialSettings(String(body.section || "general"), body.value));
    if (action === "save-source") return ok(await saveSource(body, body.id ? Number(body.id) : undefined));
    if (action === "delete-source") return ok({ deleted: await deleteSource(Number(body.id)) });
    if (action === "save-feed") {
      const feed = await saveFeed(body, body.id ? Number(body.id) : undefined);
      return ok(feed, body.id ? 200 : 201);
    }
    if (action === "delete-feed") return ok({ deleted: await deleteFeed(Number(body.id)) });
    if (action === "duplicate-feed") return ok(await duplicateFeed(Number(body.id)), 201);
    if (action === "save-item") {
      const item = await saveFeedItem(body, body.id ? Number(body.id) : undefined);
      return ok(item, body.id ? 200 : 201);
    }
    if (action === "delete-item") return ok({ deleted: await deleteFeedItem(Number(body.id)) });
    if (action === "hide-item") return ok(await setItemHidden(Number(body.id), !!body.hidden));
    if (action === "reorder-items") return ok(await reorderFeedItems(Number(body.feedId), (body.ids || []).map(Number)));
    if (action === "refresh-feed") return ok(await refreshFeed(Number(body.id)));
    if (action === "refresh-all") return ok(await refreshAllFeeds());
    return fail("Unknown action", 400);
  } catch (error) {
    return socialFailure(error);
  }
}
