import { hubError, sendHubNotification } from "@/lib/sms/hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Transactional notification dispatch. Authorization (scoped Bearer with
// sms:notify/sms:write, or an administrator/editor session) lives in
// sendHubNotification(); anonymous callers fail closed.
export async function POST(req: Request) {
    const contentType = req.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json"))
        return hubError("invalid_request", { error: "Content-Type must be application/json." });
    let body: any;
    try {
        body = await req.json();
    }
    catch {
        return hubError("invalid_request", { error: "Request body must be valid JSON." });
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
        return hubError("invalid_request");
    if (body.to === undefined || body.to === null)
        return hubError("invalid_request", { error: "to is required." });
    if (body.message === undefined || body.message === null || !String(body.message).trim())
        return hubError("invalid_request", { error: "message is required." });
    return sendHubNotification({
        req,
        to: body.to,
        message: body.message,
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.templateId !== undefined ? { templateId: body.templateId } : {}),
        ...(body.vars !== undefined ? { vars: body.vars } : {}),
        ...(body.sender !== undefined ? { sender: body.sender } : {}),
        ...(body.sensitive !== undefined ? { sensitive: body.sensitive } : {}),
    });
}