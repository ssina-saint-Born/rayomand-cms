import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { getDb, now, withTransaction } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { getDiscoveryEntity } from "./entities";
import { assertPublicDiscoveryUrl, discoveryHostname, isLoopbackDiscoveryHost, isPrivateDiscoveryAddress } from "./network";
import { getDiscoverySettings } from "./settings";
import { enqueueJob, getProfile } from "./store";
import type { DiscoveryEntityKind, DiscoveryJob, DiscoverySettings } from "./types";

const INDEXNOW_ENDPOINT = "https://api.indexnow.org/IndexNow";
const INDEXNOW_THROTTLE_MS = 120_000;
const INDEXNOW_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 16 * 1024;
const KEY_PATTERN = /^[a-zA-Z0-9_-]{16,64}$/;

export interface IndexNowConfiguration {
  origin: string;
  key: string;
  keyLocation: string;
}

export interface IndexNowSubmission {
  id: number;
  urls: string[];
  status: "queued" | "sent" | "failed";
  response_code: number | null;
  response_body: string;
  error: string;
  created_at: string;
  completed_at: string | null;
}

export interface IndexNowThrottleDecision {
  allowed: boolean;
  retry_after_seconds: number;
  last_submission_at: string | null;
}

export interface IndexNowQueueResult {
  queued: boolean;
  job_id?: number;
  reason: string;
}

export class DiscoveryIndexNowError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function validateIndexNowKey(value: string): boolean {
  return KEY_PATTERN.test(value);
}

export function normalizeIndexNowOrigin(value: string): string {
  let url: URL;
  try { url = new URL(String(value || "").trim()); } catch { throw new DiscoveryIndexNowError("A valid public site URL is required for IndexNow."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new DiscoveryIndexNowError("IndexNow requires an HTTP(S) site URL.");
  if (url.username || url.password) throw new DiscoveryIndexNowError("The IndexNow site URL may not contain credentials.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host || isLoopbackDiscoveryHost(host) || isPrivateDiscoveryAddress(host)
    || host.endsWith(".local") || host.endsWith(".internal") || (!host.includes(".") && isIP(host) === 0))
    throw new DiscoveryIndexNowError("IndexNow requires a public site origin.");
  url.hostname = isIP(host) === 6 ? `[${host}]` : host;
  return url.origin;
}

export function normalizeIndexNowUrl(value: string, origin: string): string {
  const normalizedOrigin = normalizeIndexNowOrigin(origin);
  let url: URL;
  try { url = new URL(String(value || "").trim(), `${normalizedOrigin}/`); } catch { throw new DiscoveryIndexNowError("Invalid IndexNow URL."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new DiscoveryIndexNowError("IndexNow URLs must use HTTP(S).");
  if (url.username || url.password) throw new DiscoveryIndexNowError("IndexNow URLs may not contain credentials.");
  if (url.origin !== normalizedOrigin) throw new DiscoveryIndexNowError("IndexNow URLs must belong to the configured public site origin.");
  url.hash = "";
  if (url.href.length > 2048) throw new DiscoveryIndexNowError("IndexNow URLs may not exceed 2048 characters.");
  return url.href;
}

export function formatIndexNowKeyLocation(origin: string, key: string): string {
  const normalizedOrigin = normalizeIndexNowOrigin(origin);
  if (!validateIndexNowKey(key)) throw new DiscoveryIndexNowError("Invalid IndexNow key.");
  return `${normalizedOrigin}/api/discovery/indexnow/key/${encodeURIComponent(key)}`;
}

export function indexNowThrottleDecision(lastSubmissionAt: string | null | undefined, at = Date.now()): IndexNowThrottleDecision {
  const last = lastSubmissionAt ? Date.parse(lastSubmissionAt) : Number.NaN;
  if (!Number.isFinite(last)) return { allowed: true, retry_after_seconds: 0, last_submission_at: lastSubmissionAt || null };
  const elapsed = at - last;
  if (elapsed >= INDEXNOW_THROTTLE_MS) return { allowed: true, retry_after_seconds: 0, last_submission_at: lastSubmissionAt! };
  return {
    allowed: false,
    retry_after_seconds: Math.max(1, Math.ceil((INDEXNOW_THROTTLE_MS - elapsed) / 1000)),
    last_submission_at: lastSubmissionAt!,
  };
}

async function getIndexNowConfiguration(validateDestination: boolean): Promise<IndexNowConfiguration> {
  const [discovery, site] = await Promise.all([getDiscoverySettings(), getSettings()]);
  if (!discovery.indexnow_enabled) throw new DiscoveryIndexNowError("IndexNow is disabled in Discovery settings.", 409);
  if (!validateIndexNowKey(discovery.indexnow_key)) throw new DiscoveryIndexNowError("A valid IndexNow key is not configured.");
  const origin = normalizeIndexNowOrigin(site.site_url);
  if (validateDestination) await assertPublicDiscoveryUrl(new URL(origin));
  return { origin, key: discovery.indexnow_key, keyLocation: formatIndexNowKeyLocation(origin, discovery.indexnow_key) };
}

function normalizedUrls(values: string[], origin: string): string[] {
  if (!Array.isArray(values) || !values.length) throw new DiscoveryIndexNowError("At least one IndexNow URL is required.");
  if (values.length > 100) throw new DiscoveryIndexNowError("At most 100 IndexNow URLs may be submitted at once.");
  return [...new Set(values.map((value) => normalizeIndexNowUrl(String(value || ""), origin)))];
}

function submissionFromRow(row: any): IndexNowSubmission {
  let urls = row?.urls ?? [];
  if (typeof urls === "string") {
    try { urls = JSON.parse(urls); } catch { urls = []; }
  }
  return {
    id: Number(row.id),
    urls: Array.isArray(urls) ? urls.map(String) : [],
    status: row.status,
    response_code: row.response_code == null ? null : Number(row.response_code),
    response_body: String(row.response_body || ""),
    error: String(row.error || ""),
    created_at: row.created_at,
    completed_at: row.completed_at || null,
  };
}

export async function listIndexNowSubmissions(limit = 20): Promise<IndexNowSubmission[]> {
  const rows = await getDb().many("SELECT * FROM ry_discovery_indexnow_submissions ORDER BY created_at DESC,id DESC LIMIT $1", Math.max(1, Math.min(100, limit)));
  return rows.map(submissionFromRow);
}

function safeResponseBody(value: string, key: string): string {
  const redacted = value.split(key).join("[redacted]").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return redacted.slice(0, 1000);
}

async function readBoundedBody(response: Response): Promise<string> {
  if (!response.body) return "";
  if (Number(response.headers.get("content-length") || 0) > MAX_RESPONSE_BYTES)
    throw new DiscoveryIndexNowError("The IndexNow response exceeded the size limit.", 502);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new DiscoveryIndexNowError("The IndexNow response exceeded the size limit.", 502);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export async function submitIndexNowUrls(values: string[]): Promise<{ submission: IndexNowSubmission | null; throttled: boolean; retry_after_seconds: number }> {
  const configuration = await getIndexNowConfiguration(true);
  const urls = normalizedUrls(values, configuration.origin);
  const reservation = await withTransaction(async () => {
    await getDb().execute("SELECT pg_advisory_xact_lock(7845232)");
    const timestamp = now();
    const latest = await getDb().one("SELECT created_at FROM ry_discovery_indexnow_submissions ORDER BY created_at DESC,id DESC LIMIT 1");
    const decision = indexNowThrottleDecision(latest?.created_at, Date.now());
    if (!decision.allowed) return { decision, row: null };
    const row = await getDb().one(
      `INSERT INTO ry_discovery_indexnow_submissions (urls,status,created_at) VALUES ($1::jsonb,'queued',$2) RETURNING *`,
      JSON.stringify(urls), timestamp,
    );
    return { decision, row };
  });
  if (!reservation.row) {
    return { submission: null, throttled: true, retry_after_seconds: reservation.decision.retry_after_seconds };
  }
  const submission = submissionFromRow(reservation.row);
  const endpoint = new URL(INDEXNOW_ENDPOINT);
  endpoint.searchParams.set("host", discoveryHostname(new URL(urls[0]).hostname));
  endpoint.searchParams.set("key", configuration.key);
  endpoint.searchParams.set("keyLocation", configuration.keyLocation);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INDEXNOW_TIMEOUT_MS);
  let response: Response | null = null;
  let body = "";
  let error = "";
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ urlList: urls }),
      redirect: "error",
      signal: controller.signal,
    });
    body = safeResponseBody(await readBoundedBody(response), configuration.key);
    if (!response.ok) error = `IndexNow endpoint returned HTTP ${response.status}.`;
  } catch (caught) {
    if (caught instanceof DiscoveryIndexNowError) error = caught.message;
    else if (controller.signal.aborted) error = "IndexNow request timed out.";
    else error = "IndexNow request failed.";
  } finally {
    clearTimeout(timer);
  }
  const status = error ? "failed" : "sent";
  const completed = now();
  const row = await getDb().one(
    `UPDATE ry_discovery_indexnow_submissions SET status=$1,response_code=$2,response_body=$3,error=$4,completed_at=$5 WHERE id=$6 RETURNING *`,
    status, response?.status ?? null, body, error, completed, submission.id,
  );
  return { submission: submissionFromRow(row), throttled: false, retry_after_seconds: 0 };
}

export async function enqueueIndexNowUrls(values: string[], entity?: { kind: DiscoveryEntityKind; id: number }): Promise<DiscoveryJob> {
  const configuration = await getIndexNowConfiguration(false);
  const urls = normalizedUrls(values, configuration.origin);
  const digest = createHash("sha256").update(urls.join("\n")).digest("hex");
  return enqueueJob("discovery.indexnow", {
    urls,
    entity_kind: entity?.kind || "",
    entity_id: entity?.id || 0,
  }, `discovery-indexnow:${digest}`);
}

export async function notifyIndexNowPublish(kind: DiscoveryEntityKind, id: number, previousStatus: string | null, status: string): Promise<IndexNowQueueResult> {
  if (status !== "publish" || previousStatus === "publish") return { queued: false, reason: "No publish transition." };
  try {
    const discovery = await getDiscoverySettings();
    if (!discovery.indexnow_enabled) return { queued: false, reason: "IndexNow is disabled." };
    const entity = await getDiscoveryEntity(kind, id);
    if (!entity || entity.status !== "publish") return { queued: false, reason: "Published entity is unavailable." };
    const profile = await getProfile(kind, id);
    const job = await enqueueIndexNowUrls([profile?.canonical_url || entity.path], { kind, id });
    console.info("[Discovery Search Intelligence] IndexNow publish queued", { entity: `${kind}:${id}`, job_id: job.id });
    return { queued: true, job_id: job.id, reason: "Queued for the authorized Discovery worker." };
  } catch {
    console.error("[Discovery Search Intelligence] IndexNow publish queue failed", { entity: `${kind}:${id}` });
    return { queued: false, reason: "IndexNow validation or queueing failed; publishing was not blocked." };
  }
}

export async function getIndexNowStatus(): Promise<Record<string, any>> {
  const [discovery, site, submissions] = await Promise.all([getDiscoverySettings(), getSettings(), listIndexNowSubmissions(20)]);
  let origin = "";
  let keyLocation = "";
  let error = "";
  try {
    origin = normalizeIndexNowOrigin(site.site_url);
    if (validateIndexNowKey(discovery.indexnow_key)) keyLocation = formatIndexNowKeyLocation(origin, discovery.indexnow_key);
    if (!discovery.indexnow_enabled) error = "IndexNow is disabled.";
    else if (!validateIndexNowKey(discovery.indexnow_key)) error = "A valid IndexNow key is not configured.";
  } catch (caught) {
    error = caught instanceof DiscoveryIndexNowError ? caught.message : "IndexNow settings are invalid.";
  }
  const jobs = await getDb().many(
    "SELECT id,status,attempts,next_run_at,last_error,updated_at FROM ry_discovery_jobs WHERE kind='discovery.indexnow' ORDER BY updated_at DESC,id DESC LIMIT 20",
  );
  const latest = submissions[0];
  return {
    enabled: discovery.indexnow_enabled,
    configured: discovery.indexnow_enabled && !error,
    key_configured: validateIndexNowKey(discovery.indexnow_key),
    origin,
    key_location: keyLocation,
    throttle_seconds: INDEXNOW_THROTTLE_MS / 1000,
    throttle: indexNowThrottleDecision(latest?.created_at),
    error,
    submissions,
    jobs,
  };
}

export function indexNowSettingsValid(settings: DiscoverySettings): boolean {
  return settings.indexnow_enabled && validateIndexNowKey(settings.indexnow_key);
}
