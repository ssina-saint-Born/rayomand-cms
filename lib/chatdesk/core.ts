import { getDb, now } from "@/lib/db";
import { ChatDeskValidationError, chatdeskId, sanitizeSchedule, validateAgent, validateWidgetSettings } from "./types";

export const CHATDESK_DEFAULTS = {
  widget: {
    display: { mode: "all", includePages: [], excludePages: [], showOnDesktop: true, showOnMobile: true },
    style: {
      title: "Start a Conversation", responseText: "The team typically replies in a few minutes.",
      description: "", backgroundColor: "#2db742", textColor: "#ffffff", position: "right",
      bottomDistance: 30, sideDistance: 30, launcherLabel: "Need help?", showLauncherLabel: true,
      widgetMode: "selector", showConsent: false, consentText: "I agree to start a chat session.", showPoweredBy: false,
    },
    analytics: { enabledGoogle: false, enabledFacebook: false, enabledGa4: false },
    links: { desktopMode: "web", mobileMode: "app", openInNewTab: true },
  },
  commerce: { enabled: false, position: "after_add_to_cart", agentIds: [] as number[] },
};

export async function ensureChatDeskDefaults(): Promise<void> {
  for (const [key, value] of Object.entries(CHATDESK_DEFAULTS)) {
    await getDb().execute(
      "INSERT INTO ry_chatdesk_settings (key,value,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (key) DO NOTHING",
      key, JSON.stringify(value), now(),
    );
  }
}

export async function getChatDeskSetting(key: string): Promise<any> {
  await ensureChatDeskDefaults();
  const row = await getDb().one("SELECT value FROM ry_chatdesk_settings WHERE key=$1", key);
  return row ? JSON.parse(JSON.stringify(row.value)) : {};
}

export async function allChatDeskSettings(): Promise<Record<string, any>> {
  await ensureChatDeskDefaults();
  const rows = await getDb().many("SELECT key,value FROM ry_chatdesk_settings ORDER BY key");
  return Object.fromEntries(rows.map((row) => [row.key, JSON.parse(JSON.stringify(row.value))]));
}

export async function saveChatDeskSetting(key: string, value: any): Promise<any> {
  if (!/^[a-z0-9_-]{1,60}$/.test(key)) throw new ChatDeskValidationError("Invalid settings section.");
  const next = key === "widget" ? validateWidgetSettings(value || {}) : value && typeof value === "object" ? value : {};
  await ensureChatDeskDefaults();
  await getDb().execute(
    "INSERT INTO ry_chatdesk_settings (key,value,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at",
    key, JSON.stringify(next), now(),
  );
  return JSON.parse(JSON.stringify(next));
}

export async function listAgents(surface?: "widget" | "product"): Promise<any[]> {
  const where = surface === "widget" ? "WHERE is_active=1 AND show_on_widget=1" : surface === "product" ? "WHERE is_active=1 AND show_on_product=1" : "";
  const rows = await getDb().many(`SELECT * FROM ry_chatdesk_agents ${where} ORDER BY sort_order ASC, id ASC`);
  return rows.map((row) => ({ ...row, schedule: row.schedule || {}, style: row.style || {} }));
}

export async function getAgent(id: number): Promise<any | null> {
  const row = await getDb().one("SELECT * FROM ry_chatdesk_agents WHERE id=$1", chatdeskId(id, "Agent"));
  return row ? { ...row, schedule: row.schedule || {}, style: row.style || {} } : null;
}

export async function saveAgent(input: any, existingId?: number): Promise<any> {
  const v = validateAgent(input, existingId);
  if (v.id) {
    await getDb().execute(
      `UPDATE ry_chatdesk_agents SET name=$1,role_title=$2,avatar_url=$3,channel_value=$4,channel_type=$5,default_message=$6,
       welcome_text=$7,away_text=$8,offline_text=$9,always_available=$10,schedule=$11::jsonb,timezone=$12,is_active=$13,
       sort_order=$14,show_on_widget=$15,show_on_product=$16,style=$17::jsonb,updated_at=$18 WHERE id=$19`,
      v.name, v.role_title, v.avatar_url, v.channel_value, v.channel_type, v.default_message, v.welcome_text, v.away_text,
      v.offline_text, v.always_available, v.schedule, v.timezone, v.is_active, v.sort_order, v.show_on_widget, v.show_on_product, v.style, now(), v.id,
    );
    return getAgent(v.id);
  }
  const row = await getDb().execute(
    `INSERT INTO ry_chatdesk_agents (name,role_title,avatar_url,channel_value,channel_type,default_message,welcome_text,away_text,
     offline_text,always_available,schedule,timezone,is_active,sort_order,show_on_widget,show_on_product,style,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17::jsonb,$18,$18) RETURNING id`,
    v.name, v.role_title, v.avatar_url, v.channel_value, v.channel_type, v.default_message, v.welcome_text, v.away_text,
    v.offline_text, v.always_available, v.schedule, v.timezone, v.is_active, v.sort_order, v.show_on_widget, v.show_on_product, v.style, now(),
  );
  return getAgent(Number(row.id));
}

export async function deleteAgent(id: number): Promise<boolean> {
  await getDb().execute("DELETE FROM ry_chatdesk_agents WHERE id=$1", chatdeskId(id, "Agent"));
  return true;
}

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function agentAvailability(agent: any, at = new Date()): { online: boolean; message: string } {
  if (!agent) return { online: false, message: "Unavailable" };
  if (Number(agent.always_available) === 1) return { online: true, message: "Online" };
  const schedule = typeof agent.schedule === "string" ? JSON.parse(agent.schedule || "{}") : (agent.schedule || {});
  const weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][at.getUTCDay()];
  const day = schedule[weekday] || { isWorkingOnDay: 0, workHours: [] };
  if (!day.isWorkingOnDay) return { online: false, message: agent.offline_text || "Unavailable" };
  const minutes = at.getUTCHours() * 60 + at.getUTCMinutes();
  const hours = Array.isArray(day.workHours) ? day.workHours : [];
  for (const slot of hours) {
    const start = toMinutes(String(slot.startTime || "00:00"));
    const end = toMinutes(String(slot.endTime || "00:00"));
    if (minutes >= start && minutes < end) return { online: true, message: "Online" };
  }
  return { online: false, message: agent.away_text || "Away" };
}

export async function logChatDeskEvent(input: { agentId?: number | null; eventType: string; pageUrl?: string; pageTitle?: string; channelValue?: string; meta?: any }) {
  await getDb().execute(
    "INSERT INTO ry_chatdesk_events (agent_id,event_type,page_url,page_title,channel_value,meta,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)",
    input.agentId || null, String(input.eventType || "click").slice(0, 60), String(input.pageUrl || "").slice(0, 2000),
    String(input.pageTitle || "").slice(0, 500), String(input.channelValue || "").slice(0, 500), JSON.stringify(input.meta || {}), now(),
  );
}

export async function chatDeskAnalytics() {
  const [agents, active, events] = await Promise.all([
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_chatdesk_agents"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_chatdesk_agents WHERE is_active=1"),
    getDb().one("SELECT COUNT(*)::int AS total FROM ry_chatdesk_events"),
  ]);
  return { agents: agents.total, active: active.total, events: events.total };
}
