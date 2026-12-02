import { ok, fail, readBody } from "@/lib/api";
import { chatDeskFailure, requireChatDeskManager } from "@/lib/chatdesk/api-guard";
import { agentAvailability, allChatDeskSettings, chatDeskAnalytics, deleteAgent, getAgent, listAgents, saveAgent, saveChatDeskSetting } from "@/lib/chatdesk/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const view = url.searchParams.get("view") || "overview";
  const gate = await requireChatDeskManager();
  if (gate.res) return gate.res;
  try {
    if (view === "overview") {
      const [agents, settings, analytics] = await Promise.all([listAgents(), allChatDeskSettings(), chatDeskAnalytics()]);
      return ok({ agents, settings, analytics });
    }
    if (view === "agents") return ok(await listAgents());
    if (view === "agent") {
      const agent = await getAgent(Number(url.searchParams.get("id")));
      if (!agent) return fail("Agent not found", 404);
      return ok(agent);
    }
    if (view === "settings") return ok(await allChatDeskSettings());
    if (view === "analytics") return ok(await chatDeskAnalytics());
    return fail("Unknown view", 400);
  } catch (error) {
    return chatDeskFailure(error);
  }
}

export async function POST(req: Request) {
  const body = await readBody(req);
  const action = String(body.action || "");
  const gate = await requireChatDeskManager();
  if (gate.res) return gate.res;
  try {
    if (action === "save-agent") {
      const agent = await saveAgent(body, body.id ? Number(body.id) : undefined);
      return ok(agent, body.id ? 200 : 201);
    }
    if (action === "delete-agent") return ok({ deleted: await deleteAgent(Number(body.id)) });
    if (action === "save-settings") return ok(await saveChatDeskSetting(String(body.section || "widget"), body.value));
    if (action === "availability") return ok(agentAvailability(await getAgent(Number(body.id))));
    return fail("Unknown action", 400);
  } catch (error) {
    return chatDeskFailure(error);
  }
}
