import { getDb, now, withTransaction } from "@/lib/db";
import { followUserIds } from "./engagement";
import { getPost, setPostStatus } from "./posts";
import { getAssemblySettings } from "./settings";
import { getTopic, setTopicFlag } from "./topics";

export type AssemblyReportItemType = "topic" | "post";

export const ASSEMBLY_REPORT_REASONS = [
  "spam",
  "harassment",
  "inappropriate",
  "off_topic",
  "misinformation",
  "copyright",
  "other",
] as const;
export type AssemblyReportReason = (typeof ASSEMBLY_REPORT_REASONS)[number];

export interface SubmissionCheckInput {
  identity: string;
  action: string;
  title?: string;
  body?: string;
  isGuest?: boolean;
}

export interface ReportItemInput {
  itemType: AssemblyReportItemType;
  itemId: number;
  userId: number;
  reason: AssemblyReportReason;
  details?: string;
}

export interface ListReportsOptions {
  status?: "open" | "resolved" | "all";
  itemType?: AssemblyReportItemType;
  itemId?: number;
  limit?: number;
  offset?: number;
  forumIds?: number[];
}

export interface ModerationLogInput {
  actorId: number;
  action: string;
  itemType: string;
  itemId: number;
  details?: string;
}

/**
 * Call immediately before creating a topic or reply. A rejected submission
 * throws and is never added to the rate-limit log.
 */
export async function checkSubmission(input: SubmissionCheckInput): Promise<void> {
  return withTransaction(async () => {
    const identity = normalizeIdentity(input.identity);
    const action = normalizeAction(input.action);
    const settings = await getAssemblySettings();
    const title = String(input.title || "");
    const body = String(input.body || "");
    const text = normalizeForMatch(`${title}\n${body}`);

    const blockedTerm = settings.blockedTerms
      .split(",")
      .map((term) => normalizeForMatch(term))
      .filter(Boolean)
      .find((term) => text.includes(term));
    if (blockedTerm) throw new Error("Your submission contains a blocked term.");

    const maxLinks = Math.max(0, Math.trunc(settings.maxLinksPerPost));
    if (countLinks(text) > maxLinks) {
      throw new Error("Your submission contains too many links.");
    }

    const cooldownSeconds = input.isGuest ? settings.guestCooldownSeconds : settings.postCooldownSeconds;
    if (cooldownSeconds <= 0) return;
    await getDb().execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", `${identity}:${action}`);
    const cutoff = new Date(Date.now() - cooldownSeconds * 1000).toISOString();
    const latest = await getDb().one(
      `SELECT created_at FROM ry_assembly_submission_log
       WHERE identity=$1 AND action=$2 AND created_at>=$3
       ORDER BY created_at DESC,id DESC LIMIT 1`,
      identity, action, cutoff,
    );
    if (!latest) return;
    const latestTime = Date.parse(String(latest.created_at));
    const elapsed = Number.isFinite(latestTime) ? Date.now() - latestTime : 0;
    const remaining = Math.max(1, Math.ceil((cooldownSeconds * 1000 - elapsed) / 1000));
    throw new Error(`Please wait ${remaining} seconds before submitting again.`);
  });
}

/** Call only after the topic or reply has been accepted and stored. */
export async function recordSubmission(identity: string, action: string): Promise<void> {
  const cleanIdentity = normalizeIdentity(identity);
  const cleanAction = normalizeAction(action);
  await getDb().execute(
    "INSERT INTO ry_assembly_submission_log (identity,action,created_at) VALUES ($1,$2,$3)",
    cleanIdentity, cleanAction, now(),
  );
}

export async function logModeration(input: ModerationLogInput): Promise<void> {
  const actorId = positiveInteger(input.actorId, "A moderation actor is required.");
  const action = String(input.action || "").trim().slice(0, 100);
  const itemType = String(input.itemType || "").trim().slice(0, 32);
  const itemId = Math.max(0, Math.trunc(Number(input.itemId) || 0));
  const details = String(input.details || "").trim();
  if (!action || !itemType) throw new Error("A moderation action and item type are required.");
  if (details.length > 4000) throw new Error("Moderation details are too long.");
  await getDb().execute(
    `INSERT INTO ry_assembly_moderation_log (actor_id,action,item_type,item_id,details,created_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    actorId, action, itemType, itemId, details, now(),
  );
}

export async function reportItem(input: ReportItemInput): Promise<any> {
  const itemType = normalizeReportItemType(input.itemType);
  const itemId = positiveInteger(input.itemId, "A report item is required.");
  const userId = positiveInteger(input.userId, "Sign in to report an item.");
  const reason = normalizeReportReason(input.reason);
  if (input.details !== undefined && typeof input.details !== "string") throw new Error("Report details must be text.");
  const details = String(input.details || "").trim();
  if (details.length > 2000) throw new Error("Report details must be 2000 characters or fewer.");

  const item = itemType === "topic" ? await getTopic(itemId) : await getPost(itemId);
  if (!item) throw new Error(itemType === "topic" ? "Topic not found." : "Reply not found.");

  return withTransaction(async () => {
    const inserted = await getDb().one(
      `INSERT INTO ry_assembly_reports (item_type,item_id,user_id,reason,details,status,created_at,resolved_at)
       VALUES ($1,$2,$3,$4,$5,'open',$6,'')
       ON CONFLICT DO NOTHING RETURNING *`,
      itemType, itemId, userId, reason, details, now(),
    );
    if (inserted) {
      await logModeration({
        actorId: userId,
        action: "report_created",
        itemType,
        itemId,
        details: JSON.stringify({ reportId: Number(inserted.id), reason }),
      });
      return { ...inserted, duplicate: false };
    }

    const existing = await getDb().one(
      `SELECT * FROM ry_assembly_reports
       WHERE item_type=$1 AND item_id=$2 AND user_id=$3 AND status='open'
       ORDER BY id DESC LIMIT 1`,
      itemType, itemId, userId,
    );
    if (!existing) throw new Error("Unable to save the report. Please try again.");
    return { ...existing, duplicate: true };
  });
}

export async function listReports(options: ListReportsOptions = {}): Promise<{ items: any[]; total: number }> {
  const status = options.status || "open";
  if (!["open", "resolved", "all"].includes(status)) throw new Error("Invalid report status.");
  const clauses: string[] = [];
  const values: any[] = [];
  if (status !== "all") { values.push(status); clauses.push(`r.status=$${values.length}`); }
  if (options.itemType) {
    const itemType = normalizeReportItemType(options.itemType);
    values.push(itemType);
    clauses.push(`r.item_type=$${values.length}`);
  }
  if (options.itemId) {
    values.push(positiveInteger(options.itemId, "A report item is required."));
    clauses.push(`r.item_id=$${values.length}`);
  }
  if (options.forumIds) {
    values.push(options.forumIds);
    clauses.push(`COALESCE(t.forum_id,pt.forum_id)=ANY($${values.length}::int[])`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const total = Number((await getDb().one(`SELECT COUNT(*)::int AS count FROM ry_assembly_reports r ${where}`, ...values)).count || 0);
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit || 50)));
  const offset = Math.max(0, Math.trunc(options.offset || 0));
  const rows = await getDb().many(
    `SELECT r.*,u.username AS reporter_username,u.display_name AS reporter_display_name,
       t.title AS topic_title,t.slug AS topic_slug,
       p.title AS post_title,p.topic_id AS post_topic_id,pt.title AS post_topic_title,pt.slug AS post_topic_slug
     FROM ry_assembly_reports r
     LEFT JOIN users u ON u.id=r.user_id
     LEFT JOIN ry_assembly_topics t ON r.item_type='topic' AND t.id=r.item_id
     LEFT JOIN ry_assembly_posts p ON r.item_type='post' AND p.id=r.item_id
     LEFT JOIN ry_assembly_topics pt ON pt.id=p.topic_id
     ${where}
     ORDER BY r.status='open' DESC,r.created_at DESC,r.id DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    ...values, limit, offset,
  );
  return { items: rows.map(reportRow), total };
}

export async function resolveReport(
  reportId: number,
  actorId: number,
  options: { unapprove?: boolean; note?: string } = {},
): Promise<any> {
  const id = positiveInteger(reportId, "A report is required.");
  const actor = positiveInteger(actorId, "A moderation actor is required.");
  const note = String(options.note || "").trim();
  if (note.length > 1000) throw new Error("Resolution notes must be 1000 characters or fewer.");
  const unapprove = options.unapprove === true;

  return withTransaction(async () => {
    const report = await getDb().one("SELECT * FROM ry_assembly_reports WHERE id=$1 FOR UPDATE", id);
    if (!report) throw new Error("Report not found.");
    if (report.status !== "open") throw new Error("This report is already resolved.");
    const resolved = await getDb().one(
      "UPDATE ry_assembly_reports SET status='resolved',resolved_at=$2 WHERE id=$1 AND status='open' RETURNING *",
      id, now(),
    );
    if (!resolved) throw new Error("This report is already resolved.");

    let unapproved = false;
    if (unapprove) {
      if (report.item_type === "topic" && await getTopic(Number(report.item_id))) {
        await setTopicFlag(Number(report.item_id), "status", "pending");
        unapproved = true;
      } else if (report.item_type === "post" && await getPost(Number(report.item_id))) {
        await setPostStatus(Number(report.item_id), "pending");
        unapproved = true;
      }
    }
    await logModeration({
      actorId: actor,
      action: "report_resolved",
      itemType: String(report.item_type),
      itemId: Number(report.item_id),
      details: JSON.stringify({ reportId: id, unapproved, note }),
    });
    return { ...resolved, unapproved };
  });
}

/** Recipient IDs for activity/email notifications when a member is followed. */
export async function followRecipientIds(targetUserId: number, excludeUserId: number): Promise<number[]> {
  const target = positiveInteger(targetUserId, "A member is required.");
  const exclude = Math.max(0, Math.trunc(Number(excludeUserId) || 0));
  const ids = await followUserIds(target, exclude);
  return Array.from(new Set(ids.map((id) => Math.trunc(Number(id) || 0)).filter((id) => id > 0 && id !== exclude)));
}

function normalizeIdentity(value: string): string {
  const identity = String(value || "").trim().slice(0, 255);
  if (!identity) throw new Error("A submission identity is required.");
  return identity;
}

function normalizeAction(value: string): string {
  const action = String(value || "").trim().toLowerCase().slice(0, 64);
  if (!action) throw new Error("A submission action is required.");
  return action;
}

function normalizeReportItemType(value: unknown): AssemblyReportItemType {
  if (value !== "topic" && value !== "post") throw new Error("Invalid report item type.");
  return value;
}

function normalizeReportReason(value: unknown): AssemblyReportReason {
  if (typeof value !== "string" || !(ASSEMBLY_REPORT_REASONS as readonly string[]).includes(value)) {
    throw new Error("Please select a valid report reason.");
  }
  return value as AssemblyReportReason;
}

function positiveInteger(value: unknown, message: string): number {
  const number = Math.trunc(Number(value) || 0);
  if (number <= 0) throw new Error(message);
  return number;
}

function normalizeForMatch(value: string): string {
  return decodeEntities(String(value || "")).normalize("NFKC").toLowerCase();
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", zero: "\u200b",
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const hex = code[1].toLowerCase() === "x";
      const point = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    return named[code.toLowerCase()] ?? entity;
  });
}

function countLinks(value: string): number {
  let count = 0;
  let text = String(value || "");
  text = text.replace(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>[\s\S]*?<\/a>/gi, () => {
    count += 1;
    return " ";
  });
  text = text.replace(/!?\[[^\]]*\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g, (_match, target: string) => {
    count += 1;
    return " ";
  });
  text = text.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, " ");
  const urls = text.match(/\b(?:https?:\/\/|www\.)[^\s<>"']+|(?:\/\/)[^\s<>"']+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\.[a-z]{2,63}(?::\d+)?(?:[/?#][^\s<>"']*)?/gi) || [];
  return count + urls.length;
}

function reportRow(row: any): any {
  const isTopic = row.item_type === "topic";
  const slug = isTopic ? row.topic_slug : row.post_topic_slug;
  return {
    ...row,
    item_title: isTopic ? row.topic_title : (row.post_title || row.post_topic_title),
    item_url: slug
      ? isTopic
        ? `/assembly/t/${slug}`
        : `/assembly/t/${slug}#post-${Number(row.item_id)}`
      : null,
  };
}
