import { hubError, issueHubOtp } from "@/lib/sms/hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Hub OTP issuance. Authorization (scoped Bearer, staff/device/session rules)
// and all policy checks live in issueHubOtp(); this handler only enforces the
// transport contract and delegates.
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
    const purpose = String(body.purpose ?? "");
    const phone = body.phone === undefined || body.phone === null ? "" : String(body.phone);
    if (!phone.trim())
        return hubError("invalid_request", { error: "phone is required." });
    return issueHubOtp({ req, purpose, phone, vars: body.vars });
}