import { hubError, verifyHubOtp } from "@/lib/sms/hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Hub OTP verification. Authorization and challenge binding live in
// verifyHubOtp(); this handler only enforces the transport contract.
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
    const challengeToken = body.challenge_token === undefined || body.challenge_token === null ? "" : String(body.challenge_token);
    const code = body.code === undefined || body.code === null ? "" : String(body.code);
    if (!challengeToken.trim())
        return hubError("invalid_request", { error: "challenge_token is required." });
    if (!/^\d{6,8}$/.test(code.trim()))
        return hubError("invalid_request", { error: "code must contain 6 to 8 digits." });
    return verifyHubOtp({ req, purpose, challengeToken, code });
}