import { getDb, now } from "../db";
import { getMailSettings, logMailEvent, type MailSettings } from "./settings";
import { providerFor, buildRecordPlan, type DesiredRecord, type DnsProvider, type RemoteRecord } from "./dns";
import { sealSecret } from "./secrets";
import { generateDkimKey } from "./engine/dkim";
import { hashPassword } from "./engine/password";
import { ensureDefaultFolders, SPECIAL_USE } from "./engine/store";
import { isLocalDomain } from "./engine/accounts";

// Domain and mailbox administration. There is no remote mail server any more:
// a domain is a row, a mailbox is a row plus a password hash, and the protocol
// daemons read the same tables. This module is the only writer of both.

export interface MailDomain {
    id: number;
    name: string;
    dkim_selector: string;
    dkim_public_key: string;
    dns_zone_id: string;
    dns_synced_at: string | null;
    catch_all: string;
    enabled: boolean;
    created_at: string;
    // Present only when "auto-apply DNS after adding a domain" ran; additive,
    // so existing consumers of the create-domain response keep working.
    dns_auto_result?: { applied: number; skipped: number; failed: number; error?: string } | null;
}

export interface MailAccount {
    id: number;
    domain_id: number;
    address: string;
    local_part: string;
    display_name: string;
    quota_mb: number;
    linked_user_id: number | null;
    enabled: boolean;
    created_at: string;
}

export async function listDomains(): Promise<MailDomain[]> {
    const rows = await getDb().many("SELECT * FROM mail_domains ORDER BY name ASC");
    return rows.map(normalizeDomain);
}

function normalizeDomain(r: any): MailDomain {
    return {
        id: Number(r.id),
        name: String(r.name),
        dkim_selector: String(r.dkim_selector || "mail"),
        dkim_public_key: String(r.dkim_public_key || ""),
        dns_zone_id: String(r.dns_zone_id || ""),
        dns_synced_at: r.dns_synced_at || null,
        catch_all: String(r.catch_all || ""),
        enabled: !!r.enabled,
        created_at: String(r.created_at),
    };
}

export async function addDomain(name: string): Promise<MailDomain> {
    const clean = name.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(clean))
        throw new Error("Enter a valid domain, for example example.com.");
    const existing = await getDb().one("SELECT id FROM mail_domains WHERE lower(name)=lower($1)", clean);
    if (existing)
        throw new Error("This domain is already added.");

    // Every domain gets its own signing key. The selector includes the key
    // generation so rotating is just adding a second record.
    const selector = `mail${Date.now().toString(36).slice(-4)}`;
    const key = generateDkimKey(selector);

    const id = (await getDb().execute(
        "INSERT INTO mail_domains (name,dkim_selector,dkim_public_key,dkim_private_key,created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        clean, key.selector, key.dnsValue, sealSecret(key.privateKey), now(),
    )).id;
    await logMailEvent("domain", `Domain ${clean} added`, { selector: key.selector });
    const created = normalizeDomain(await getDb().one("SELECT * FROM mail_domains WHERE id=$1", id));

    // dns_auto: push the record plan straight away. A transient provider error
    // must never roll back or fail the domain itself, so this is non-fatal and
    // the outcome travels back as an additive field.
    const settings = await getMailSettings();
    if (settings.dns_auto && settings.dns_token) {
        try {
            const outcome = await applyDnsForDomain(id);
            created.dns_auto_result = { applied: outcome.applied, skipped: outcome.skipped, failed: outcome.failed.length };
        }
        catch (e) {
            await logMailEvent("dns", `Automatic DNS apply failed for ${clean}`, (e as Error).message, "error");
            created.dns_auto_result = { applied: 0, skipped: 0, failed: 0, error: (e as Error).message };
        }
    }
    return created;
}

export async function removeDomain(id: number): Promise<void> {
    const row = await getDb().one("SELECT * FROM mail_domains WHERE id=$1", id);
    if (!row)
        throw new Error("Domain not found.");
    const accounts = await getDb().many("SELECT id FROM mail_accounts WHERE domain_id=$1", id);
    for (const a of accounts)
        await removeAccount(Number(a.id));
    await getDb().execute("DELETE FROM mail_dns_records WHERE domain_id=$1", id);
    await getDb().execute("DELETE FROM mail_domains WHERE id=$1", id);
    await logMailEvent("domain", `Domain ${row.name} removed`, { id });
}

export async function rotateDkim(domainId: number): Promise<MailDomain> {
    const row = await getDb().one("SELECT * FROM mail_domains WHERE id=$1", domainId);
    if (!row)
        throw new Error("Domain not found.");
    const selector = `mail${Date.now().toString(36).slice(-4)}`;
    const key = generateDkimKey(selector);
    await getDb().execute(
        "UPDATE mail_domains SET dkim_selector=$1, dkim_public_key=$2, dkim_private_key=$3 WHERE id=$4",
        key.selector, key.dnsValue, sealSecret(key.privateKey), domainId,
    );
    await logMailEvent("domain", `DKIM rotated for ${row.name}`, { selector: key.selector });
    return normalizeDomain(await getDb().one("SELECT * FROM mail_domains WHERE id=$1", domainId));
}

export async function setCatchAll(domainId: number, address: string): Promise<void> {
    const row = await getDb().one("SELECT name FROM mail_domains WHERE id=$1", domainId);
    if (!row)
        throw new Error("Domain not found.");
    const clean = address.trim().toLowerCase();
    // Both forms work downstream (resolveRecipients appends "@<domain>" when the
    // value has no at-sign), so accept a bare local part or a full address — and
    // still reject a dangling "name@" with nothing after the at-sign.
    if (clean && !/^[a-z0-9._+-]+(@[a-z0-9.-]+)?$/.test(clean))
        throw new Error("Catch-all must be a local part or a full address.");
    await getDb().execute("UPDATE mail_domains SET catch_all=$1 WHERE id=$2", clean, domainId);
    await logMailEvent("domain", `Catch-all for ${row.name} set to ${clean || "(none)"}`, { id: domainId });
}

// ── Accounts ─────────────────────────────────────────────────────────────────
export async function listAccounts(domainId?: number): Promise<MailAccount[]> {
    const rows = domainId
        ? await getDb().many("SELECT * FROM mail_accounts WHERE domain_id=$1 ORDER BY address ASC", domainId)
        : await getDb().many("SELECT * FROM mail_accounts ORDER BY address ASC");
    return rows.map(normalizeAccount);
}

function normalizeAccount(r: any): MailAccount {
    return {
        id: Number(r.id),
        domain_id: Number(r.domain_id),
        address: String(r.address),
        local_part: String(r.local_part),
        display_name: String(r.display_name || ""),
        quota_mb: Number(r.quota_mb || 0),
        linked_user_id: r.linked_user_id == null ? null : Number(r.linked_user_id),
        enabled: !!r.enabled,
        created_at: String(r.created_at),
    };
}

export async function addAccount(input: {
    domainId: number;
    localPart: string;
    displayName?: string;
    secret: string;
    quotaMb?: number;
    linkedUserId?: number | null;
}): Promise<MailAccount> {
    const domain = await getDb().one("SELECT * FROM mail_domains WHERE id=$1", input.domainId);
    if (!domain)
        throw new Error("Domain not found.");
    const local = String(input.localPart || "").trim().toLowerCase();
    if (!/^[a-z0-9._+-]{1,64}$/.test(local))
        throw new Error("Enter a valid mailbox name (letters, digits, dot, dash, underscore).");
    if (local.startsWith(".") || local.endsWith(".") || local.includes(".."))
        throw new Error("Mailbox name cannot start or end with a dot, or contain two dots in a row.");
    const address = `${local}@${String(domain.name).toLowerCase()}`;
    const existing = await getDb().one("SELECT id FROM mail_accounts WHERE lower(address)=lower($1)", address);
    if (existing)
        throw new Error("This mailbox already exists.");

    // No explicit quota means the operator-wide default; an explicit value (0
    // included) always wins. 0 stays "unlimited" — enforcement lives in store.
    let quotaMb = Math.max(0, Math.floor(Number(input.quotaMb) || 0));
    if (input.quotaMb === undefined || input.quotaMb === null) {
        const settings = await getMailSettings();
        quotaMb = Math.max(0, Math.floor(Number(settings.default_quota_mb) || 0));
    }

    const passwordHash = await hashPassword(input.secret);
    const id = (await getDb().execute(
        `INSERT INTO mail_accounts (domain_id,address,local_part,display_name,password_hash,quota_mb,linked_user_id,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        input.domainId, address, local, input.displayName || "", passwordHash, quotaMb, input.linkedUserId ?? null, now(),
    )).id;
    await ensureDefaultFolders(id);
    await logMailEvent("account", `Mailbox ${address} created`, { id });
    return normalizeAccount(await getDb().one("SELECT * FROM mail_accounts WHERE id=$1", id));
}

export async function removeAccount(id: number): Promise<void> {
    const row = await getDb().one("SELECT * FROM mail_accounts WHERE id=$1", id);
    if (!row)
        throw new Error("Mailbox not found.");
    const { deleteAccountData } = await import("./engine/store-maintenance");
    await deleteAccountData(id);
    await getDb().execute("DELETE FROM mail_accounts WHERE id=$1", id);
    await logMailEvent("account", `Mailbox ${row.address} removed`, { id });
}

export async function setAccountSecret(id: number, secret: string): Promise<void> {
    const row = await getDb().one("SELECT id FROM mail_accounts WHERE id=$1", id);
    if (!row)
        throw new Error("Mailbox not found.");
    const hash = await hashPassword(secret);
    await getDb().execute("UPDATE mail_accounts SET password_hash=$1 WHERE id=$2", hash, id);
    await logMailEvent("account", `Password updated for mailbox #${id}`, { id });
}

export async function setAccountEnabled(id: number, enabled: boolean): Promise<void> {
    const row = await getDb().one("SELECT id FROM mail_accounts WHERE id=$1", id);
    if (!row)
        throw new Error("Mailbox not found.");
    await getDb().execute("UPDATE mail_accounts SET enabled=$1 WHERE id=$2", enabled ? 1 : 0, id);
    await logMailEvent("account", `Mailbox #${id} ${enabled ? "enabled" : "disabled"}`, { id });
}

export async function setAccountQuota(id: number, quotaMb: number): Promise<void> {
    const row = await getDb().one("SELECT id FROM mail_accounts WHERE id=$1", id);
    if (!row)
        throw new Error("Mailbox not found.");
    const clean = Math.max(0, Math.floor(Number(quotaMb) || 0));
    await getDb().execute("UPDATE mail_accounts SET quota_mb=$1 WHERE id=$2", clean, id);
    await logMailEvent("account", `Quota for mailbox #${id} set to ${clean} MB`, { id, quotaMb: clean });
}

// Ties a mailbox to a CMS user so that user reaches webmail with the single
// CMS login (no second password).
export async function setAccountUser(id: number, userId: number | null): Promise<void> {
    const row = await getDb().one("SELECT id FROM mail_accounts WHERE id=$1", id);
    if (!row)
        throw new Error("Mailbox not found.");
    if (userId) {
        const user = await getDb().one("SELECT id FROM users WHERE id=$1", userId);
        if (!user)
            throw new Error("User not found.");
    }
    await getDb().execute("UPDATE mail_accounts SET linked_user_id=$1 WHERE id=$2", userId, id);
    await logMailEvent("account", `Mailbox #${id} linked to user ${userId ?? "none"}`, { id, userId });
}

export async function accountForUser(user: { id: number; email: string | null }): Promise<MailAccount | null> {
    let row = await getDb().one("SELECT * FROM mail_accounts WHERE linked_user_id=$1 AND enabled=1 ORDER BY id LIMIT 1", user.id);
    if (!row && user.email)
        row = await getDb().one("SELECT * FROM mail_accounts WHERE lower(address)=lower($1) AND enabled=1 LIMIT 1", user.email);
    return row ? normalizeAccount(row) : null;
}

// ── DNS ──────────────────────────────────────────────────────────────────────
export async function domainRecords(domainId: number) {
    return getDb().many("SELECT * FROM mail_dns_records WHERE domain_id=$1 ORDER BY record_type, name", domainId);
}

export async function planForDomain(domainId: number): Promise<DesiredRecord[]> {
    const settings = await getMailSettings();
    const domain = await getDb().one("SELECT * FROM mail_domains WHERE id=$1", domainId);
    if (!domain)
        throw new Error("Domain not found.");
    return buildRecordPlan({
        domain: String(domain.name),
        mailHost: settings.mail_hostname || settings.public_hostname,
        publicHost: settings.public_hostname || settings.mail_hostname,
        dkimSelector: String(domain.dkim_selector || "mail"),
        dkimKey: String(domain.dkim_public_key || ""),
        catchAllReport: `postmaster@${domain.name}`,
    });
}

export interface ApplyResult {
    applied: number;
    skipped: number;
    failed: Array<{ record: DesiredRecord; error: string }>;
}

export async function applyDnsForDomain(domainId: number, options: { prune?: boolean } = {}): Promise<ApplyResult> {
    const settings = await getMailSettings();
    const provider = providerFor(settings);
    if (!provider)
        throw new Error("No DNS provider is configured. Add a Cloudflare API token in settings.");
    const domain = await getDb().one("SELECT * FROM mail_domains WHERE id=$1", domainId);
    if (!domain)
        throw new Error("Domain not found.");

    const zone = await provider.findZone(String(domain.name));
    if (!zone)
        throw new Error(`DNS zone for ${domain.name} was not found in ${provider.label}.`);

    const plan = await planForDomain(domainId);
    const remote = await provider.listRecords(zone.id);

    // Non-blocking sanity checks: the MX/SRV targets are only useful if the
    // mail hostname actually resolves, and an orange-clouded A record breaks
    // every mail protocol. Both are the operator's to fix in the zone.
    const mailHost = String(settings.mail_hostname || settings.public_hostname || "").toLowerCase().replace(/\.$/, "");
    if (mailHost) {
        const addressRecords = remote.filter((r) => (r.record_type === "A" || r.record_type === "AAAA") && r.name.toLowerCase().replace(/\.$/, "") === mailHost);
        if (addressRecords.length === 0)
            await logMailEvent("dns", `No A or AAAA record exists for ${mailHost} in the zone — MX and SRV targets will not resolve until one is created manually.`, { domain: domain.name }, "warning");
        else if (addressRecords.some((r) => r.proxied === true))
            await logMailEvent("dns", `${mailHost} is proxied (orange cloud) in the DNS zone — SMTP, IMAP and POP3 connections will fail. Set that record to DNS-only.`, { domain: domain.name }, "warning");
    }

    // A zone may legitimately hold several records of the same type and name
    // (a site-verification TXT beside the SPF TXT, a backup MX). Index them all
    // and only ever modify a record this installation owns — a colliding record
    // belonging to somebody else is left alone and created beside, never
    // overwritten. dns_auto makes this run without an operator looking, so
    // silently rewriting an existing record is not acceptable.
    const byKey = new Map<string, RemoteRecord[]>();
    for (const r of remote) {
        const key = `${r.record_type}|${r.name}`.toLowerCase();
        const list = byKey.get(key);
        if (list)
            list.push(r);
        else
            byKey.set(key, [r]);
    }
    const ownedIds = new Set(
        (await getDb().many("SELECT remote_id FROM mail_dns_records WHERE domain_id=$1 AND remote_id<>''", domainId))
            .map((r: any) => String(r.remote_id)),
    );

    const result: ApplyResult = { applied: 0, skipped: 0, failed: [] };
    const keepIds = new Set<string>();

    for (const record of plan) {
        const key = `${record.record_type}|${record.name}`.toLowerCase();
        const candidates = byKey.get(key) || [];
        const owned = candidates.find((r) => ownedIds.has(r.id)) || null;
        // Nothing owned, but the zone already holds an identical record (added by
        // hand or an earlier tool): adopt it rather than failing on a duplicate.
        const match = owned || candidates.find((r) => !ownedIds.has(r.id) && sameRecord(r, record)) || null;
        try {
            if (match) {
                const same = sameRecord(match, record);
                const remoteId = match.id;
                keepIds.add(remoteId);
                if (!same) {
                    await provider.updateRecord(zone.id, remoteId, record);
                    await upsertLocal(domainId, record, "synced", "", remoteId);
                    result.applied++;
                }
                else {
                    await upsertLocal(domainId, record, "synced", "", remoteId);
                    result.skipped++;
                }
            }
            else {
                const remoteId = await provider.createRecord(zone.id, record);
                keepIds.add(remoteId);
                await upsertLocal(domainId, record, "synced", "", remoteId);
                result.applied++;
            }
        }
        catch (e) {
            await upsertLocal(domainId, record, "error", (e as Error).message, match?.id || "");
            result.failed.push({ record, error: (e as Error).message });
        }
    }

    // Bound the DKIM overlap. Rotating writes a new selector, so the previous
    // selector's TXT record stays valid for mail already in flight; keeping
    // every one of them would accumulate records without limit. Keep the current
    // selector plus one previous and remove anything older, remotely and locally.
    // Both retained selectors' remote ids are added to keepIds so a prune run
    // never deletes the previous selector's TXT prematurely.
    const dkimKeepRows = (await getDb().many(
        "SELECT name, remote_id FROM mail_dns_records WHERE domain_id=$1 AND record_type='TXT' ORDER BY id DESC",
        domainId,
    ) as any[]).filter((r) => String(r.name ?? "").toLowerCase().endsWith(`._domainkey.${String(domain.name).toLowerCase()}`));
    for (const row of dkimKeepRows.slice(0, 2)) {
        const rid = String(row.remote_id || "");
        if (rid)
            keepIds.add(rid);
    }
    await pruneStaleDkim(domainId, String(domain.name), provider, zone.id);

    if (options.prune) {
        for (const r of remote) {
            if (keepIds.has(r.id))
                continue;
            const ours = await getDb().one("SELECT id FROM mail_dns_records WHERE domain_id=$1 AND remote_id=$2", domainId, r.id);
            if (!ours)
                continue;
            try {
                await provider.deleteRecord(zone.id, r.id);
                await getDb().execute("DELETE FROM mail_dns_records WHERE domain_id=$1 AND remote_id=$2", domainId, r.id);
            }
            catch { /* retry next run */ }
        }
    }

    await getDb().execute("UPDATE mail_domains SET dns_zone_id=$1, dns_synced_at=$2 WHERE id=$3", zone.id, now(), domainId);
    await logMailEvent("dns", `DNS applied for ${domain.name}`, result);
    return result;
}

// SRV records carry their real identity in the structured data (weight, port,
// target). Cloudflare's GET response does not reliably echo service/proto, so
// comparing them would mark every apply as a change and re-PUT forever; compare
// only the fields guaranteed to be present. MX records must also match on
// priority so a wrong remote priority gets repaired.
function sameRecord(match: any, record: DesiredRecord): boolean {
    if (record.record_type === "SRV" && match.srv) {
        return Number(match.srv.priority ?? 0) === Number(record.priority ?? 0)
            && Number(match.srv.weight ?? 0) === Number(record.weight ?? 0)
            && Number(match.srv.port ?? 0) === Number(record.port ?? 0)
            && String(match.srv.target ?? "") === String(record.target ?? record.content);
    }
    if (record.record_type === "MX") {
        return String(match.content) === String(record.content)
            && Number(match.priority ?? 0) === Number(record.priority ?? 0);
    }
    return String(match.content) === String(record.content);
}

// Remove DKIM TXT rows older than the current selector plus one for overlap.
// Best effort: a provider failure must not fail the apply, and the row is kept
// so the next run retries the deletion.
async function pruneStaleDkim(domainId: number, domainName: string, provider: DnsProvider, zoneId: string): Promise<void> {
    const suffix = `._domainkey.${domainName.toLowerCase()}`;
    const rows = (await getDb().many(
        "SELECT id, name, remote_id FROM mail_dns_records WHERE domain_id=$1 AND record_type='TXT' ORDER BY id DESC",
        domainId,
    ) as any[]).filter((r) => String(r.name).toLowerCase().endsWith(suffix));
    if (rows.length <= 2)
        return;
    for (const row of rows.slice(2)) {
        const remoteId = String(row.remote_id || "");
        if (remoteId) {
            try {
                await provider.deleteRecord(zoneId, remoteId);
            }
            catch {
                continue; // leave the row so a later run retries
            }
        }
        await getDb().execute("DELETE FROM mail_dns_records WHERE id=$1", Number(row.id));
    }
}

async function upsertLocal(domainId: number, record: DesiredRecord, status: string, error: string, remoteId: string): Promise<void> {
    const db = getDb();
    // content is part of the row's unique key, so a rotated DKIM key or a new
    // target would otherwise strand the previous 'synced' twin beside the new
    // row. Replace any row for the same type+name whose content changed.
    await db.execute(
        "DELETE FROM mail_dns_records WHERE domain_id=$1 AND record_type=$2 AND name=$3 AND content<>$4",
        domainId, record.record_type, record.name, record.content,
    );
    await db.execute(
        `INSERT INTO mail_dns_records (domain_id,record_type,name,content,priority,managed,remote_id,status,last_error,updated_at)
         VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,$9)
         ON CONFLICT (domain_id,record_type,name,content) DO UPDATE SET
            status=EXCLUDED.status, last_error=EXCLUDED.last_error, remote_id=EXCLUDED.remote_id,
            priority=EXCLUDED.priority, updated_at=EXCLUDED.updated_at`,
        domainId, record.record_type, record.name, record.content, record.priority ?? null, remoteId, status, error, now(),
    );
}

// ── Status ───────────────────────────────────────────────────────────────────
export async function mailStatus(): Promise<{
    domains: number;
    accounts: number;
    messages: number;
    queued: number;
    failed: number;
    dns_pending: number;
    storageBytes: number;
}> {
    const db = getDb();
    const domains = await db.one("SELECT count(*) AS c FROM mail_domains WHERE enabled=1");
    const accounts = await db.one("SELECT count(*) AS c FROM mail_accounts WHERE enabled=1");
    const messages = await db.one("SELECT count(*) AS c FROM mail_messages");
    const queued = await db.one("SELECT count(*) AS c FROM mail_outbox WHERE status='queued'");
    const failed = await db.one("SELECT count(*) AS c FROM mail_outbox WHERE status='failed'");
    // Nothing writes status='pending' — upsertLocal always records 'synced' or
    // 'error' — so counting only 'pending' produced a permanently zero tile.
    // "Needs attention" means every managed row not confirmed in the zone.
    const dnsPending = await db.one("SELECT count(*) AS c FROM mail_dns_records WHERE status<>'synced'");
    const storage = await db.one("SELECT coalesce(sum(size),0) AS s FROM mail_messages");
    return {
        domains: Number(domains?.c || 0),
        accounts: Number(accounts?.c || 0),
        messages: Number(messages?.c || 0),
        queued: Number(queued?.c || 0),
        failed: Number(failed?.c || 0),
        dns_pending: Number(dnsPending?.c || 0),
        storageBytes: Number(storage?.s || 0),
    };
}

// ── Connection test ──────────────────────────────────────────────────────────
// Kept for the admin UI, but now it verifies local state and DNS instead of a
// remote server.
export async function testConnection(): Promise<{ ok: boolean; message: string }> {
    const settings = await getMailSettings();
    if (!settings.mail_hostname)
        return { ok: false, message: "Set the mail hostname first (for example mail.example.com)." };
    const domains = await getDb().many("SELECT name FROM mail_domains WHERE enabled=1");
    if (!domains.length)
        return { ok: false, message: "No domain is added yet." };
    const local = await isLocalDomain(String(domains[0].name));
    await logMailEvent("connection", "Local mail engine check", { domains: domains.length, local });
    return {
        ok: local,
        message: `Local mail engine ready. ${domains.length} domain(s), host ${settings.mail_hostname}.`,
    };
}

// ── Port 25 preflight ────────────────────────────────────────────────────────
// Outbound port 25 is the one thing a self-hosted mail server cannot fix in
// code: many VPS providers block it. This check reports the truth so the
// operator knows to ask their provider, instead of chasing a phantom bug.
export interface Port25Report {
    outbound: "open" | "blocked" | "unknown";
    detail: string;
    checked_at: string;
}

let port25Cache: { value: Port25Report; at: number } | null = null;

export async function checkPort25(): Promise<Port25Report> {
    if (port25Cache && Date.now() - port25Cache.at < 300_000)
        return port25Cache.value;
    const net = await import("node:net");
    const report = await new Promise<Port25Report>((resolve) => {
        // gmail's MX is a stable, widely reachable target for a TCP reach test.
        const socket = net.createConnection({ host: "gmail-smtp-in.l.google.com", port: 25 });
        const done = (outbound: Port25Report["outbound"], detail: string) => {
            socket.destroy();
            resolve({ outbound, detail, checked_at: now() });
        };
        const timer = setTimeout(() => done("unknown", "The check timed out after 8 seconds."), 8000);
        socket.once("connect", () => { clearTimeout(timer); done("open", "Outbound port 25 is reachable to remote mail servers."); });
        socket.once("error", (error: NodeJS.ErrnoException) => {
            clearTimeout(timer);
            const blocked = ["ETIMEDOUT", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"].includes(String(error.code));
            done(blocked ? "blocked" : "unknown", blocked
                ? "Outbound port 25 is blocked. Ask your hosting provider to unblock it; until then the CMS cannot deliver mail to Gmail/Outlook, though local mailboxes still receive internal mail."
                : `Could not determine port 25 state: ${error.message}`);
        });
    });
    port25Cache = { value: report, at: Date.now() };
    return report;
}

export { SPECIAL_USE };
