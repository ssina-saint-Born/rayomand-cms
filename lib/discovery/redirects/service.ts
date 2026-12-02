import { getDb, now, withTransaction } from "@/lib/db";
import { getSettings } from "@/lib/options";
import { deleteRedirect, listRedirects, saveRedirect } from "../store";
import type { DiscoveryRedirect } from "../types";
import { compileDiscoveryPattern, normalizeDiscoveryPath, validateDiscoveryTarget } from "./resolve";

const STATUSES = new Set([301, 302, 307, 410, 451]);

export async function validateDiscoveryRedirect(input: DiscoveryRedirect): Promise<DiscoveryRedirect> {
  if (!input || typeof input.origin !== "string" || typeof input.target !== "string") throw new Error("Origin and target are required.");
  const rawOrigin = input.origin.trim();
  if (/[:]/.test(rawOrigin) || rawOrigin.startsWith("//")) throw new Error("Redirect origin must be a local path.");
  const origin = normalizeDiscoveryPath(rawOrigin);
  if (!rawOrigin || origin === "/" && rawOrigin !== "/") throw new Error("Invalid redirect origin.");
  if (!origin.startsWith("/") || /[?#]/.test(rawOrigin)) throw new Error("Redirect origin must be a local path without query or fragment.");
  if (origin.length > 2048) throw new Error("Redirect origin is too long.");
  if (!STATUSES.has(Number(input.status_code))) throw new Error("Unsupported redirect status.");
  if (!["exact", "regex"].includes(input.format)) throw new Error("Unsupported redirect format.");
  if (!["preserve", "drop", "append"].includes(input.query_policy)) throw new Error("Unsupported query policy.");
  if (!/^[a-z]{2}(?:-[a-z]{2})?$|^$/.test(input.lang || "")) throw new Error("Invalid redirect language.");
  const target = input.target.trim();
  if (![410, 451].includes(Number(input.status_code)) && !target) throw new Error("A redirect target is required.");
  if (input.format === "regex" && !compileDiscoveryPattern(origin)) throw new Error("Invalid regular expression.");
  if (target) {
    const validation = validateDiscoveryTarget(target);
    if (!validation.ok) throw new Error(validation.reason);
  }
  if (target && input.format === "exact") {
    const settings = await getSettings();
    let targetPath = target;
    if (/^https?:\/\//i.test(target)) {
      const targetUrl = new URL(target);
      if (settings.site_url && targetUrl.origin === new URL(settings.site_url).origin) targetPath = targetUrl.pathname;
    }
    if (targetPath.startsWith("/") && normalizeDiscoveryPath(targetPath) === origin && !new URL(target, settings.site_url || "https://rayomand.invalid").search) {
      throw new Error("A redirect cannot point to itself.");
    }
  }
  return {
    ...input,
    origin,
    target: target.slice(0, 2048),
    status_code: Number(input.status_code) as DiscoveryRedirect["status_code"],
    format: input.format,
    query_policy: input.query_policy,
    append_query: String(input.append_query || "").replace(/^\?/, "").slice(0, 1000),
    lang: String(input.lang || "").toLowerCase(),
    priority: Math.max(-1000, Math.min(1000, Number(input.priority) || 0)),
    enabled: Boolean(input.enabled),
  };
}

export async function createOrUpdateDiscoveryRedirect(input: DiscoveryRedirect): Promise<DiscoveryRedirect> {
  const clean = await validateDiscoveryRedirect(input);
  if (clean.id) {
    const existing = (await listRedirects()).find((redirect) => redirect.id === clean.id);
    if (!existing) throw new Error("Redirect not found.");
  }
  const duplicate = (await listRedirects()).find((redirect) =>
    redirect.id !== clean.id && redirect.origin === clean.origin && redirect.format === clean.format && redirect.lang === clean.lang,
  );
  if (duplicate) throw new Error("A redirect with this origin already exists.");
  return saveRedirect(clean);
}

export async function importDiscoveryRedirects(rows: DiscoveryRedirect[]): Promise<{ imported: number }> {
  return withTransaction(async () => {
    let imported = 0;
    for (const row of rows) {
      const clean = await validateDiscoveryRedirect(row);
      const duplicate = (await listRedirects()).find((redirect) => redirect.origin === clean.origin && redirect.format === clean.format && redirect.lang === clean.lang);
      if (duplicate) await deleteRedirect(duplicate.id!);
      await saveRedirect(clean);
      imported++;
    }
    return { imported };
  });
}

export async function recordDiscoveryHit(ruleId: number, path: string, referrer: string): Promise<void> {
  if (!Number.isInteger(ruleId) || ruleId <= 0 || path.length > 4096) return;
  const bucket = new Date().toISOString().slice(0, 13);
  let hash = 2166136261;
  for (const char of path) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  let host = "";
  try { if (referrer) host = new URL(referrer).hostname.slice(0, 253); } catch { host = ""; }
  const timestamp = now();
  await withTransaction(async () => {
    await getDb().execute(
      `INSERT INTO ry_discovery_redirect_hits (redirect_id,bucket,path_hash,referrer_host,count,last_hit_at)
       VALUES ($1,$2,$3,$4,1,$5)
       ON CONFLICT (redirect_id,bucket,path_hash,referrer_host) DO UPDATE SET count=ry_discovery_redirect_hits.count+1,last_hit_at=EXCLUDED.last_hit_at`,
      [ruleId, bucket, (hash >>> 0).toString(16), host, timestamp],
    );
    await getDb().execute(
      "UPDATE ry_discovery_redirects SET hits=hits+1,last_hit_at=$1 WHERE id=$2",
      [timestamp, ruleId],
    );
  });
}
