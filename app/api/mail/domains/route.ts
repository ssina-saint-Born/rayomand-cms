import { readBody } from "@/lib/api";
import { mailOk, mailFail, requireAdmin, errorMessage } from "@/lib/mail/http";
import { listDomains, addDomain, removeDomain, planForDomain, applyDnsForDomain, domainRecords, rotateDkim, setCatchAll } from "@/lib/mail/service";
import { getMailSettings } from "@/lib/mail/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    return mailOk({ domains: await listDomains() });
}

export async function POST(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    try {
        const domain = await addDomain(String(body.name || ""));
        return mailOk({ domain }, "Domain added.");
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
        return mailFail("Missing domain id.");
    try {
        await removeDomain(id);
        return mailOk(null, "Domain removed.");
    }
    catch (e) {
        return mailFail(errorMessage(e));
    }
}

// PUT runs a DNS action for one domain: "plan" (preview) or "apply".
export async function PUT(req: Request) {
    const denied = await requireAdmin();
    if (denied)
        return denied;
    const body = await readBody(req);
    const id = Number(body.domain_id || 0);
    if (!id)
        return mailFail("Missing domain id.");
    const action = String(body.action || "plan");
    try {
        if (action === "plan") {
            return mailOk({ plan: await planForDomain(id), records: await domainRecords(id) });
        }
        if (action === "apply") {
            const result = await applyDnsForDomain(id, { prune: !!body.prune });
            return mailOk({ result, records: await domainRecords(id) }, `DNS applied: ${result.applied} changed, ${result.skipped} unchanged, ${result.failed.length} failed.`);
        }
        if (action === "rotate_dkim") {
            const domain = await rotateDkim(id);
            // The new public key only means something once the TXT record is
            // updated, so re-apply DNS when auto-apply is on. Non-fatal: the
            // rotation itself must succeed even if the provider is unreachable.
            let dns_auto_result: { applied: number; skipped: number; failed: number; error?: string } | null = null;
            const settings = await getMailSettings();
            if (settings.dns_auto && settings.dns_token) {
                try {
                    const r = await applyDnsForDomain(id);
                    dns_auto_result = { applied: r.applied, skipped: r.skipped, failed: r.failed.length };
                }
                catch (e) {
                    dns_auto_result = { applied: 0, skipped: 0, failed: 0, error: errorMessage(e) };
                }
            }
            return mailOk({ domain, dns_auto_result }, "DKIM key rotated.");
        }
        if (action === "catch_all") {
            await setCatchAll(id, String(body.address ?? ""));
            return mailOk(null, "Catch-all updated.");
        }
        return mailFail("Unknown action.");
    }
    catch (e) {
        return mailFail(errorMessage(e), action === "plan" || action === "apply" ? 502 : 400);
    }
}
