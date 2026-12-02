"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";

export function useChatDeskData() {
  const [data, setData] = useState<any>({ agents: [], settings: {}, analytics: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const overview = await api<any>("/api/chatdesk?view=overview");
      setData(overview || { agents: [], settings: {}, analytics: {} });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load chat desk data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  const mutate = useCallback(async (body: Record<string, unknown>) => {
    const result = await api<any>("/api/chatdesk", { method: "POST", body: JSON.stringify(body) });
    await refresh();
    return result;
  }, [refresh]);

  return { data, loading, error, refresh, mutate };
}
