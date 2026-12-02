import { getDb, now } from "@/lib/db";
import { viewerGroupIds, type AssemblyViewer } from "./permissions";
import { json } from "./utils";

export async function ensureProfile(userId: number): Promise<any> {
  if (!userId) return null;
  await getDb().execute(
    "INSERT INTO ry_assembly_profiles (user_id,group_id,created_at,updated_at) VALUES ($1,3,$2,$2) ON CONFLICT (user_id) DO NOTHING",
    userId, now(),
  );
  return getProfile(userId);
}

export async function getProfile(userId: number): Promise<any | null> {
  const row = await getDb().one(
    `SELECT p.*, u.username, u.display_name, u.email, u.role FROM ry_assembly_profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=$1`, userId,
  );
  return row ? { ...row, fields: json(row.fields, {}) } : null;
}

export function publicProfile(row: any): any {
  return row ? sanitizePublicValue(row) : null;
}

function sanitizePublicValue(value: any): any {
  if (Array.isArray(value)) return value.map(sanitizePublicValue);
  if (value instanceof Date) return value;
  if (!value || typeof value !== "object") return value;
  const safe: Record<string, any> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (key === "fields" || /email/i.test(key) || key === "is_mention_muted") continue;
    safe[key] = sanitizePublicValue(nested);
  }
  return safe;
}

export async function listProfiles(options: { search?: string; groupId?: number; status?: string; limit?: number; offset?: number; includeSensitive?: boolean } = {}): Promise<{ items: any[]; total: number }> {
  const clauses: string[] = [];
  const values: any[] = [];
  if (options.search) { values.push(`%${options.search}%`); clauses.push(`(u.username ILIKE $${values.length} OR u.display_name ILIKE $${values.length})`); }
  if (options.groupId) { values.push(options.groupId); clauses.push(`p.group_id=$${values.length}`); }
  if (options.status) { values.push(options.status); clauses.push(`p.status=$${values.length}`); }
  else if (!options.includeSensitive) clauses.push("p.status='active'");
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const total = Number((await getDb().one(
    `SELECT COUNT(*)::int AS count FROM ry_assembly_profiles p JOIN users u ON u.id=p.user_id ${where}`, ...values,
  )).count || 0);
  const rows = await getDb().many(
    `SELECT p.*, u.username, u.display_name, u.role${options.includeSensitive ? ",u.email" : ""} FROM ry_assembly_profiles p JOIN users u ON u.id=p.user_id ${where}
     ORDER BY p.points DESC,p.posts DESC,p.user_id ASC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    ...values, Math.max(1, Math.min(200, options.limit || 50)), Math.max(0, options.offset || 0),
  );
  return { items: rows.map((row) => options.includeSensitive ? { ...row, fields: json(row.fields, {}) } : publicProfile(row)), total };
}

export async function updateProfile(userId: number, input: Record<string, any>, editorViewer: AssemblyViewer): Promise<any | null> {
  const allowed = new Set([
    "title", "avatar", "cover", "timezone", "location", "signature", "about", "occupation", "status", "group_id", "secondary_group_ids", "points",
  ]);
  const privileged = new Set(["status", "group_id", "secondary_group_ids", "points"]);
  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key)) continue;
    const { groupCan } = await import("./permissions");
    if (privileged.has(key) && !(await groupCan(editorViewer, "manage_members"))) continue;
    clean[key] = key === "status"
      ? ["active", "inactive", "banned"].includes(String(value)) ? value : "active"
      : ["group_id"].includes(key) ? Math.trunc(Number(value) || 3) : String(value || "");
  }
  if (!Object.keys(clean).length) return getProfile(userId);
  await ensureProfile(userId);
  const columns = Object.keys(clean);
  await getDb().execute(
    `UPDATE ry_assembly_profiles SET ${columns.map((key, index) => `${key}=$${index + 2}`).join(",")},updated_at=$${columns.length + 2} WHERE user_id=$1`,
    userId, ...columns.map((key) => clean[key]), now(),
  );
  return getProfile(userId);
}

export async function profileGroupIds(userId: number): Promise<number[]> {
  const viewer: AssemblyViewer = { id: userId, role: "", groupIds: [], isGuest: false };
  return viewerGroupIds(viewer);
}

export async function rebuildMemberStats(userId: number): Promise<void> {
  if (!userId) return;
  const stats = await getDb().one(
    `SELECT
      (SELECT COUNT(*)::int FROM ry_assembly_topics WHERE user_id=$1 AND status='approved') AS topics,
      (SELECT COUNT(*)::int FROM ry_assembly_topics WHERE user_id=$1 AND status='approved' AND topic_type='question') AS questions,
      (SELECT COUNT(*)::int FROM ry_assembly_posts WHERE user_id=$1 AND status='approved' AND is_first_post=0) AS posts,
      (SELECT COUNT(*)::int FROM ry_assembly_posts p JOIN ry_assembly_topics t ON t.id=p.topic_id
        WHERE p.user_id=$1 AND p.status='approved' AND p.is_first_post=0 AND p.is_answer=1 AND t.topic_type='question') AS answers,
      (SELECT COUNT(*)::int FROM ry_assembly_reactions WHERE post_user_id=$1) AS reactions_in,
      (SELECT COUNT(*)::int FROM ry_assembly_reactions WHERE user_id=$1) AS reactions_out`, userId,
  );
  await getDb().execute(
    `UPDATE ry_assembly_profiles SET topics=$2,questions=$3,posts=$4,answers=$5,reactions_in=$6,reactions_out=$7,
      points=custom_points + $4 + $5 + $6,updated_at=$8 WHERE user_id=$1`,
    userId, stats.topics || 0, stats.questions || 0, stats.posts || 0, stats.answers || 0,
    stats.reactions_in || 0, stats.reactions_out || 0, now(),
  );
}

export async function listGroups(): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_assembly_groups ORDER BY id");
}

export async function saveGroup(id: number | null, input: Record<string, any>): Promise<any> {
  const cans = typeof input.cans === "string" ? JSON.parse(input.cans) : input.cans || {};
  if (id) {
    await getDb().execute(
      `UPDATE ry_assembly_groups SET name=$2,cans=$3::jsonb,description=$4,user_title=$5,role=$6,access=$7,color=$8,visible=$9,secondary=$10,is_default=$11 WHERE id=$1`,
      id, input.name, JSON.stringify(cans), input.description || "", input.user_title || "", input.role || "",
      input.access || "standard", input.color || "", input.visible ? 1 : 0, input.secondary ? 1 : 0, input.is_default ? 1 : 0,
    );
    const row = await getDb().one("SELECT * FROM ry_assembly_groups WHERE id=$1", id);
    await syncForumPermissions(id, input.access || "standard");
    return row;
  }
  const row = await getDb().one(
    `INSERT INTO ry_assembly_groups (name,cans,description,user_title,role,access,color,visible,secondary,is_default,created_at)
     VALUES ($1,$2::jsonb,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    input.name, JSON.stringify(cans), input.description || "", input.user_title || "", input.role || "",
    input.access || "standard", input.color || "", input.visible ? 1 : 0, input.secondary ? 1 : 0, input.is_default ? 1 : 0, now(),
  );
  await syncForumPermissions(Number(row.id), input.access || "standard");
  return row;
}

export async function deleteGroup(id: number, mergeInto: number): Promise<void> {
  if (id <= 5) throw new Error("Built-in groups cannot be deleted.");
  await getDb().execute("UPDATE ry_assembly_profiles SET group_id=$2 WHERE group_id=$1", id, mergeInto);
  await getDb().execute("DELETE FROM ry_assembly_groups WHERE id=$1", id);
}

async function syncForumPermissions(groupId: number, access: string): Promise<void> {
  const forums = await getDb().many("SELECT id,permissions FROM ry_assembly_forums");
  for (const forum of forums) {
    const permissions = json(forum.permissions, {});
    permissions[String(groupId)] = access;
    await getDb().execute("UPDATE ry_assembly_forums SET permissions=$2::jsonb WHERE id=$1", forum.id, JSON.stringify(permissions));
  }
}

export async function listAccesses(): Promise<any[]> {
  return getDb().many("SELECT * FROM ry_assembly_accesses ORDER BY id");
}
