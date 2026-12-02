import { assertPublicDiscoveryUrl, requestPublicDiscoveryUrl } from "../network";
import { getDb, now } from "@/lib/db";
import type { DiscoveryWatcher } from "../types";

export async function validateDiscoveryWatcherUrl(value: string): Promise<URL> {
  const url = new URL(value);
  await assertPublicDiscoveryUrl(url);
  return url;
}

export async function checkDiscoveryWatcher(watcher: DiscoveryWatcher): Promise<Partial<DiscoveryWatcher>> {
  const started = Date.now();
  try {
    const response = await requestPublicDiscoveryUrl(new URL(watcher.url), {
      method: watcher.method,
      maxBytes: 64 * 1024,
      timeoutMs: 7000,
      headers: { "user-agent": "Rayomand-Discovery-Watcher/1.0" },
    });
    const status = response.status;
    return {
      last_status: status,
      last_latency_ms: Date.now() - started,
      last_error: status === watcher.expected_status ? "" : `Expected ${watcher.expected_status}, received ${status}.`,
      last_checked_at: now(),
      next_check_at: new Date(Date.now() + watcher.interval_seconds * 1000).toISOString(),
    };
  } catch (error) {
    return {
      last_status: null,
      last_latency_ms: Date.now() - started,
      last_error: error instanceof Error ? error.message.slice(0, 500) : "Watcher request failed.",
      last_checked_at: now(),
      next_check_at: new Date(Date.now() + watcher.interval_seconds * 1000).toISOString(),
    };
  }
}

export async function runDueDiscoveryWatchers(): Promise<number> {
  const due = await getDb().many(
    "SELECT * FROM ry_discovery_watchers WHERE enabled=1 AND next_check_at<=$1 ORDER BY next_check_at LIMIT 10",
    [now()],
  );
  for (const row of due) {
    const watcher: DiscoveryWatcher = { ...row, enabled: Boolean(Number(row.enabled)) };
    const result = await checkDiscoveryWatcher(watcher);
    await getDb().execute(
      `UPDATE ry_discovery_watchers SET last_status=$1,last_latency_ms=$2,last_error=$3,last_checked_at=$4,next_check_at=$5,updated_at=$4 WHERE id=$6`,
      [result.last_status ?? null, result.last_latency_ms ?? null, result.last_error ?? "", result.last_checked_at, result.next_check_at, watcher.id],
    );
  }
  return due.length;
}
