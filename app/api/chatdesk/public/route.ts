import { ok, fail, readBody } from "@/lib/api";
import { agentAvailability, allChatDeskSettings, listAgents, logChatDeskEvent } from "@/lib/chatdesk/core";
import { chatDeskFailure } from "@/lib/chatdesk/api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function pathAllowed(path: string, rules: any): boolean {
  if (!rules || rules.mode === "all") return true;
  const list = Array.isArray(rules.mode === "include" ? rules.includePages : rules.excludePages)
    ? (rules.mode === "include" ? rules.includePages : rules.excludePages).map(String) : [];
  const match = list.some((pattern: string) => path === pattern || path.startsWith(pattern.endsWith("*") ? pattern.slice(0, -1) : `${pattern}/`));
  return rules.mode === "include" ? match : !match;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const path = url.searchParams.get("path") || "/";
  const surface = url.searchParams.get("surface") === "product" ? "product" : "widget";
  try {
    const [settings, agents] = await Promise.all([allChatDeskSettings(), listAgents(surface)]);
    const widget = settings.widget || {};
    if (surface === "widget" && !pathAllowed(path, widget.display)) return ok({ hidden: true, agents: [], settings: widget });
    const mapped = agents.map((agent) => ({ ...agent, availability: agentAvailability(agent) }));
    return ok({ hidden: false, agents: mapped, settings: widget, commerce: settings.commerce || {} });
  } catch (error) {
    return chatDeskFailure(error);
  }
}

export async function POST(req: Request) {
  const body = await readBody(req);
  const action = String(body.action || "event");
  if (action !== "event") return fail("Unknown action", 400);
  try {
    await logChatDeskEvent({
      agentId: body.agentId ? Number(body.agentId) : null,
      eventType: String(body.eventType || "click"),
      pageUrl: String(body.pageUrl || ""),
      pageTitle: String(body.pageTitle || ""),
      channelValue: String(body.channelValue || ""),
      meta: body.meta || {},
    });
    return ok({ ok: true });
  } catch (error) {
    return chatDeskFailure(error);
  }
}
