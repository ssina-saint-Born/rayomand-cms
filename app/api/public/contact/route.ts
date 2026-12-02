import { readBody } from "@/lib/api";
import { getDb, now, withTransaction } from "@/lib/db";
import { getClientIp } from "@/lib/access/ip";
import { getSettings } from "@/lib/options";
import { deliverEmail } from "@/lib/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cors(): Record<string, string> {
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
    };
}

function response(data: any, status = 200): Response {
    return Response.json(data, { status, headers: cors() });
}

function error(message: string, status: number): Response {
    return response({ error: message, message_key: message, code: status }, status);
}

export async function OPTIONS() {
    return new Response(null, { status: 204, headers: cors() });
}

export async function POST(req: Request) {
    const body = await readBody(req);
    // Honeypot: real visitors never fill this field. Return success without storing.
    if (String(body.website || "").trim()) return response({ sent: true });
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const subject = String(body.subject || "").trim();
    const message = String(body.message || "").trim();
    if (name.length < 2 || name.length > 120) return error("Please enter your name.", 422);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return error("Please enter a valid email address.", 422);
    if (subject.length < 3 || subject.length > 200) return error("Please enter a subject.", 422);
    if (message.length < 10 || message.length > 5000) return error("Message must be between 10 and 5000 characters.", 422);

    const ip = await getClientIp() || "unknown";
    const db = getDb();
    const cutoff = new Date(Date.now() - 3600000).toISOString();
    const acceptedId = await withTransaction(async () => {
        await db.one("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", `contact:${ip}`);
        const recent = Number((await db.one(
            "SELECT COUNT(*) c FROM contact_messages WHERE ip=$1 AND created_at>$2", ip, cutoff,
        )).c);
        if (recent >= 5) return null;
        const record = await db.execute(
            "INSERT INTO contact_messages (name,email,subject,message,ip,handled,created_at) VALUES ($1,$2,$3,$4,$5,0,$6) RETURNING id",
            name, email, subject, message, ip, now(),
        );
        return Number(record.id);
    });
    if (acceptedId === null) return error("Too many messages. Please try again later.", 429);

    // The row is already durable; mail configuration/failure must not lose it.
    void (async () => {
        try {
            const settings = await getSettings();
            if (!settings.admin_email) return;
            await deliverEmail(settings.admin_email, `[Contact] ${subject}`, name, `From: ${name} <${email}>\n\n${message}`, "contact");
        } catch { /* row remains in the studio inbox */ }
    })();

    return response({ sent: true, id: acceptedId }, 202);
}
