import { getDb, now } from "@/lib/db";
import { ACCESS_PRESETS, ASSEMBLY_SETTINGS_DEFAULTS, type AssemblySettings } from "./types";

const SETTINGS_KEY = "__settings__";

export async function getAssemblySettings(): Promise<AssemblySettings> {
  await ensureAssemblyDefaults();
  const row = await getDb().one("SELECT value FROM ry_assembly_settings WHERE key=$1", SETTINGS_KEY);
  const stored = row ? (typeof row.value === "string" ? JSON.parse(row.value) : row.value) as Partial<AssemblySettings> : {};
  const result = { ...ASSEMBLY_SETTINGS_DEFAULTS, ...stored };
  result.topicsPerPage = Math.max(1, Math.min(100, Math.trunc(result.topicsPerPage)));
  result.postsPerPage = Math.max(1, Math.min(100, Math.trunc(result.postsPerPage)));
  result.threadedNesting = Math.max(1, Math.min(10, Math.trunc(result.threadedNesting)));
  result.defaultLayout = Math.max(1, Math.min(5, Math.trunc(result.defaultLayout)));
  result.postCooldownSeconds = Math.max(0, Math.min(86_400, Math.trunc(result.postCooldownSeconds)));
  result.guestCooldownSeconds = Math.max(0, Math.min(86_400, Math.trunc(result.guestCooldownSeconds)));
  result.maxLinksPerPost = Math.max(0, Math.min(100, Math.trunc(result.maxLinksPerPost)));
  result.attachmentMaxMb = Math.max(1, Math.min(20, Math.trunc(result.attachmentMaxMb)));
  result.attachmentsPerPost = Math.max(1, Math.min(10, Math.trunc(result.attachmentsPerPost)));
  return result;
}

export async function saveAssemblySettings(input: Partial<AssemblySettings>): Promise<AssemblySettings> {
  const current = await getAssemblySettings();
  const next: AssemblySettings = { ...current };
  for (const key of Object.keys(ASSEMBLY_SETTINGS_DEFAULTS) as Array<keyof AssemblySettings>) {
    if (input[key] === undefined) continue;
    const fallback = current[key];
    const value = input[key];
    if (typeof fallback === "boolean") {
      if (typeof value === "boolean") (next as any)[key] = value;
    } else if (typeof fallback === "number") {
      const number = Number(value);
      if (Number.isFinite(number)) (next as any)[key] = Math.max(0, Math.trunc(number));
    } else if (typeof value === "string") {
      (next as any)[key] = value.slice(0, 200);
    }
  }
  await getDb().execute(
    "INSERT INTO ry_assembly_settings (key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value",
    SETTINGS_KEY, JSON.stringify(next),
  );
  return next;
}

export async function ensureAssemblyDefaults(): Promise<void> {
  const db = getDb();
  for (const [access, cans] of Object.entries(ACCESS_PRESETS)) {
    await db.execute(
      "INSERT INTO ry_assembly_accesses (access,title,cans,created_at) VALUES ($1,$2,$3::jsonb,$4) ON CONFLICT (access) DO NOTHING",
      access, access.charAt(0).toUpperCase() + access.slice(1), JSON.stringify(cans), now(),
    );
  }
  const groups = [
    { name: "administrators", access: "full", role: "administrator", title: "Administrator", color: "#b91c1c", is_default: 0 },
    { name: "moderators", access: "moderator", role: "editor", title: "Moderator", color: "#1d4ed8", is_default: 0 },
    { name: "members", access: "standard", role: "subscriber", title: "Member", color: "#15803d", is_default: 1 },
    { name: "guests", access: "read", role: "", title: "Guest", color: "#64748b", is_default: 0 },
    { name: "customers", access: "standard", role: "customer", title: "Customer", color: "#7c3aed", is_default: 0 },
  ];
  for (const group of groups) {
    await db.execute(
      `INSERT INTO ry_assembly_groups (name,cans,description,user_title,role,access,color,visible,secondary,is_default,created_at)
       VALUES ($1,$2::jsonb,'',$3,$4,$5,$6,1,1,$7,$8) ON CONFLICT (name) DO NOTHING`,
      group.name, JSON.stringify(defaultGroupCans(group.access)), group.title, group.role, group.access, group.color, group.is_default, now(),
    );
  }
  await db.execute(
    "INSERT INTO ry_assembly_settings (key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO NOTHING",
    SETTINGS_KEY, JSON.stringify(ASSEMBLY_SETTINGS_DEFAULTS),
  );
}

function defaultGroupCans(access: string): Record<string, boolean> {
  const elevated = access === "full" || access === "moderator";
  return {
    manage_forums: access === "full",
    manage_settings: access === "full",
    manage_members: elevated,
    manage_groups: access === "full",
    moderate_content: elevated,
    view_statistics: true,
    view_members: access !== "read",
    view_profiles: access !== "read",
    view_avatar: true,
    have_signature: access !== "read",
    upload_avatar: access !== "read",
    upload_cover: access !== "read",
    mention: access !== "read",
    use_private: elevated,
    tag: access !== "read",
    add_topic_page: access !== "read",
  };
}
