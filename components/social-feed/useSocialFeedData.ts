"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";

export interface SocialFeedStudioData {
  overview: any;
  feeds: any[];
  sources: any[];
  settings: Record<string, any>;
  log: any[];
}

const EMPTY: SocialFeedStudioData = { overview: { analytics: {} }, feeds: [], sources: [], settings: {}, log: [] };

export function useSocialFeedData() {
  const [data, setData] = useState<SocialFeedStudioData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [overview, sources, settings, log] = await Promise.all([
        api<any>("/api/socialfeeds?view=overview"),
        api<any[]>("/api/socialfeeds?view=sources"),
        api<Record<string, any>>("/api/socialfeeds?view=settings"),
        api<any[]>("/api/socialfeeds?view=log"),
      ]);
      setData({ overview, feeds: overview.feeds || [], sources: Array.isArray(sources) ? sources : [], settings: settings || {}, log: Array.isArray(log) ? log : [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load feed data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const mutate = useCallback(async (path: string, body: Record<string, unknown>) => {
    const result = await api<any>(path, { method: "POST", body: JSON.stringify(body) });
    await refresh();
    return result;
  }, [refresh]);

  return { data, setData, loading, error, refresh, mutate };
}
