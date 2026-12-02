import pg from "pg";
import fs from "fs";
import crypto from "crypto";

const env = Object.fromEntries(
  fs.readFileSync(".env", "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
    const i = line.indexOf("=");
    return [line.slice(0, i), line.slice(i + 1)];
  }),
);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL || env.DATABASE_URL });
await db.connect();

let pass = 0, fail = 0;
const results: string[] = [];
function check(name: string, cond: boolean, detail = "") {
  if (cond) { pass++; results.push(`  PASS  ${name}`); }
  else { fail++; results.push(`  FAIL  ${name} ${detail}`); }
}

const { ensureChatDeskDefaults, saveAgent, agentAvailability, saveChatDeskSetting, listAgents, logChatDeskEvent, chatDeskAnalytics } = await import("../lib/chatdesk/core.ts");

await ensureChatDeskDefaults();
const settings = await db.query("SELECT key FROM ry_chatdesk_settings ORDER BY key");
check("chatdesk defaults seeded", settings.rowCount >= 2, String(settings.rowCount));

const suffix = crypto.randomBytes(4).toString("hex");
const agent = await saveAgent({ name: `Agent ${suffix}`, role_title: "Support", channel_value: "+989121112233", default_message: "Hello", is_active: 1, show_on_widget: 1 });
check("agent created", !!agent?.id && agent.channel_value.includes("98912"), JSON.stringify(agent));

const always = agentAvailability({ always_available: 1 }, new Date("2026-01-01T10:00:00Z"));
check("always available returns online", always.online === true, JSON.stringify(always));
const away = agentAvailability({
  always_available: 0,
  away_text: "Away now",
  offline_text: "Offline now",
  schedule: { thursday: { isWorkingOnDay: 1, workHours: [{ startTime: "08:00", endTime: "09:00" }] } },
}, new Date("2026-01-01T10:30:00Z")); // Thursday
check("outside hours returns away", away.online === false && away.message === "Away now", JSON.stringify(away));

await saveChatDeskSetting("widget", {
  display: { mode: "include", includePages: ["/shop"], excludePages: [], showOnDesktop: true, showOnMobile: true },
  style: { title: "Chat", responseText: "Reply", position: "left", showConsent: true, consentText: "Consent", launcherLabel: "Help", showLauncherLabel: true, widgetMode: "selector", bottomDistance: 30, sideDistance: 30, backgroundColor: "#2db742", textColor: "#ffffff", showPoweredBy: false, description: "" },
  analytics: { enabledGoogle: true, enabledFacebook: false, enabledGa4: true },
  links: { desktopMode: "web", mobileMode: "app", openInNewTab: true },
});
const widget = await db.query("SELECT value FROM ry_chatdesk_settings WHERE key='widget'");
check("widget settings saved", widget.rows[0]?.value?.display?.mode === "include", JSON.stringify(widget.rows[0]?.value));

await logChatDeskEvent({ agentId: agent.id, eventType: "click", pageUrl: "/shop", pageTitle: "Shop", channelValue: agent.channel_value });
const analytics = await chatDeskAnalytics();
check("analytics counts event", analytics.events >= 1 && analytics.agents >= 1, JSON.stringify(analytics));

const agents = await listAgents("widget");
check("widget agent listing includes active agent", agents.some((item: any) => Number(item.id) === Number(agent.id)), String(agents.length));

await db.query("DELETE FROM ry_chatdesk_agents WHERE id=$1", [agent.id]);
await db.end();
console.log(results.join("\n"));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
