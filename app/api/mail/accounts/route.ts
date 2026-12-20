import { readBody } from "@/lib/api";
import { mailOk, mailFail, requireAdmin, errorMessage } from "@/lib/mail/http";
import { listAccounts, addAccount, removeAccount, setAccountSecret, setAccountUser, setAccountEnabled, setAccountQuota } from "@/lib/mail/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const domainId = Number(new URL(req.url).searchParams.get("domain_id") || 0);
    return mailOk({ accounts: await listAccounts(domainId || undefined) });
}

export async function POST(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    // quota_mb: omitted/null/empty means "use the default quota from mail
    // settings". When provided it must be a finite non-negative integer; reject
    // anything else (e.g. "abc", negatives) with 400 instead of coercing to 0,
    // which would silently mean "unlimited".
    let quotaMb: number | undefined;
    if (body.quota_mb !== undefined && body.quota_mb !== null && body.quota_mb !== "") {
        const parsed = Number(body.quota_mb);
        if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed))
            return mailFail("Enter a valid quota in MB (a whole, non-negative number).");
        quotaMb = parsed;
    }
    try {
        const account = await addAccount({
            domainId: Number(body.domain_id || 0),
            localPart: String(body.local_part || ""),
            displayName: String(body.display_name || ""),
            secret: String(body.secret || ""),
            quotaMb,
            linkedUserId: body.linked_user_id ? Number(body.linked_user_id) : null,
        });
        return mailOk({ account }, "Mailbox created.");
    }
    catch (e) {
        return mailFail(errorMessage(e));
    }
}

export async function DELETE(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const id = Number(new URL(req.url).searchParams.get("id"));
    if (!id)
        return mailFail("Missing mailbox id.");
    try {
        await removeAccount(id);
        return mailOk(null, "Mailbox removed.");
    }
    catch (e) {
        return mailFail(errorMessage(e));
    }
}

export async function PUT(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    const id = Number(body.id || 0);
    if (!id)
        return mailFail("Missing mailbox id.");
    if (String(body.action || "") !== "password")
        return mailFail("Unknown action.");
    try {
        await setAccountSecret(id, String(body.secret || ""));
        return mailOk(null, "Password updated.");
    }
    catch (e) {
        return mailFail(errorMessage(e));
    }
}

export async function PATCH(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    const id = Number(body.id || 0);
    if (!id)
        return mailFail("Missing mailbox id.");
    const action = String(body.action || "");
    try {
        if (action === "link") {
            const userId = body.user_id ? Number(body.user_id) : null;
            await setAccountUser(id, userId);
            return mailOk(null, userId ? "Mailbox linked to the user; they can now open webmail with their CMS login." : "Mailbox unlinked.");
        }
        if (action === "enabled") {
            // Require a real boolean; Boolean("false") would flip the intent.
            if (typeof body.enabled !== "boolean")
                return mailFail("The enabled field must be true or false.");
            await setAccountEnabled(id, body.enabled);
            return mailOk(null, body.enabled ? "Mailbox enabled." : "Mailbox disabled.");
        }
        if (action === "quota") {
            const quota = Number(body.quota_mb);
            if (!Number.isFinite(quota))
                return mailFail("Enter a valid quota in MB.");
            await setAccountQuota(id, quota);
            return mailOk(null, "Quota updated.");
        }
        return mailFail("Unknown action.");
    }
    catch (e) {
        return mailFail(errorMessage(e));
    }
}
