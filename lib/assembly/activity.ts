import { getDb, now } from "@/lib/db";
import { getAssemblySettings } from "./settings";
import { safeEscapeHtml } from "./utils";
import { canAccessPost, canAccessTopic } from "./access";
import { getPost } from "./posts";
import { getTopic } from "./topics";
import type { AssemblyViewer } from "./permissions";

export interface ActivityInput {
  type: string;
  itemId: number;
  itemType: string;
  userId: number;
  name?: string;
  email?: string;
  content?: string;
  permalink?: string;
}

export async function recordActivity(input: ActivityInput): Promise<void> {
  const settings = await getAssemblySettings();
  if (!settings.activity) return;
  await getDb().execute(
    `INSERT INTO ry_assembly_activity (type,item_id,item_type,user_id,name,email,date,content,permalink,is_new)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1)`,
    input.type, input.itemId, input.itemType, input.userId, input.name || "", input.email || "",
    Math.floor(Date.now() / 1000), safeEscapeHtml(input.content || ""), input.permalink || "",
  );
}

export async function listActivity(options: { userId?: number; limit?: number; unreadOnly?: boolean; viewer?: AssemblyViewer } = {}): Promise<any[]> {
  const clauses: string[] = [];
  const values: any[] = [];
  if (options.userId) { values.push(options.userId); clauses.push(`user_id=$${values.length}`); }
  if (options.unreadOnly) clauses.push("is_new=1");
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await getDb().many(
    `SELECT * FROM ry_assembly_activity ${where} ORDER BY date DESC,id DESC LIMIT $${values.length + 1}`,
    ...values, Math.max(1, Math.min(200, options.limit || 50)),
  );
  if (!options.viewer) return rows;
  const visible: any[] = [];
  for (const row of rows) {
    if (row.item_type === "topic") {
      if (await canAccessTopic(options.viewer, await getTopic(Number(row.item_id)))) visible.push(row);
    } else if (row.item_type === "post") {
      if (await canAccessPost(options.viewer, await getPost(Number(row.item_id)))) visible.push(row);
    } else {
      visible.push(row);
    }
  }
  return visible;
}

export async function unreadCount(userId: number): Promise<number> {
  const row = await getDb().one("SELECT COUNT(*)::int AS count FROM ry_assembly_activity WHERE user_id=$1 AND is_new=1", userId);
  return Number(row?.count || 0);
}

export async function markActivityRead(userId: number, ids?: number[]): Promise<void> {
  if (ids?.length) {
    await getDb().execute(`UPDATE ry_assembly_activity SET is_new=0 WHERE user_id=$1 AND id = ANY($2::int[])`, userId, ids);
  } else {
    await getDb().execute("UPDATE ry_assembly_activity SET is_new=0 WHERE user_id=$1", userId);
  }
}

export async function deleteActivity(userId: number, id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_assembly_activity WHERE id=$1 AND user_id=$2", id, userId);
}

export async function queueEmail(to: string, subject: string, body: string, context = "general", relatedId = 0): Promise<void> {
  const settings = await getAssemblySettings();
  if (!settings.emailQueue || !to) return;
  await getDb().execute(
    `INSERT INTO ry_assembly_email_queue (to_email,subject,body,context,related_id,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,'pending',$6,$6)`,
    to, subject, safeEscapeHtml(body), context, relatedId, now(),
  );
}

// Drains queued assembly notification emails through the real mail engine.
// Kept here (not on the route module) because route files may only export
// Next.js request handlers.
export async function flushEmailQueue(limit = 20): Promise<{ processed: number; sent: number; failed: number }> {
  const rows = await getDb().many("SELECT * FROM ry_assembly_email_queue WHERE status='pending' ORDER BY id LIMIT $1", limit);
  let sent = 0;
  let failed = 0;
  const { deliverEmail } = await import("@/lib/mail");
  for (const row of rows) {
    try {
      await deliverEmail(String(row.to_email), String(row.subject), "Assembly notification", String(row.body), "assembly");
      await getDb().execute("UPDATE ry_assembly_email_queue SET status='sent',attempts=attempts+1,updated_at=now()::text WHERE id=$1", row.id);
      sent += 1;
    } catch (error: any) {
      await getDb().execute(
        "UPDATE ry_assembly_email_queue SET status='failed',attempts=attempts+1,error=$2,updated_at=now()::text WHERE id=$1",
        row.id, String(error?.message || error).slice(0, 300),
      );
      failed += 1;
    }
  }
  return { processed: rows.length, sent, failed };
}

export async function emailQueueStats(): Promise<{ pending: number; sent: number; failed: number }> {
  const row = await getDb().one(
    `SELECT COUNT(*) FILTER (WHERE status='pending')::int AS pending,
      COUNT(*) FILTER (WHERE status='sent')::int AS sent,
      COUNT(*) FILTER (WHERE status='failed')::int AS failed FROM ry_assembly_email_queue`,
  );
  return { pending: Number(row.pending || 0), sent: Number(row.sent || 0), failed: Number(row.failed || 0) };
}

export async function listEmailQueue(status = "pending", limit = 50): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_assembly_email_queue WHERE status=$1 ORDER BY created_at DESC LIMIT $2", status, limit);
}
