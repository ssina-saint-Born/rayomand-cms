import type { MailSettings } from "./settings";

// Desired DNS record for a mail domain. The plan is derived from the mail
// server's documented record set (MX, SPF, DKIM, DMARC, TLS-RPT, MTA-STS,
// AutoConfig/AutoDiscover, SRV, CAA) and pushed to whichever provider is set.
export interface DesiredRecord {
    record_type: "MX" | "TXT" | "CNAME" | "SRV" | "CAA";
    name: string;
    content: string;
    priority?: number;
    proxied?: boolean;
    ttl?: number;
    // SRV-only fields; Cloudflare stores these in a structured `data` object.
    service?: string;
    proto?: string;
    weight?: number;
    port?: number;
    target?: string;
}

export interface DnsZone {
    id: string;
    name: string;
}

export interface RemoteRecord {
    id: string;
    record_type: string;
    name: string;
    content: string;
    priority?: number;
    ttl?: number;
    proxied?: boolean;
    srv?: { service?: string; proto?: string; priority?: number; weight?: number; port?: number; target?: string };
}

export interface DnsProvider {
    readonly id: string;
    readonly label: string;
    verify(): Promise<{ ok: boolean; message: string }>;
    findZone(domain: string): Promise<DnsZone | null>;
    listRecords(zoneId: string): Promise<RemoteRecord[]>;
    createRecord(zoneId: string, record: DesiredRecord): Promise<string>;
    updateRecord(zoneId: string, remoteId: string, record: DesiredRecord): Promise<void>;
    deleteRecord(zoneId: string, remoteId: string): Promise<void>;
}

// ── Cloudflare ───────────────────────────────────────────────────────────────
const CF_API = "https://api.cloudflare.com/client/v4";

class CloudflareProvider implements DnsProvider {
    readonly id = "cloudflare";
    readonly label = "Cloudflare";
    constructor(private token: string) { }

    private async api(path: string, init: RequestInit = {}): Promise<any> {
        if (!this.token)
            throw new Error("Cloudflare API token is not configured.");
        const res = await fetch(CF_API + path, {
            ...init,
            headers: {
                Authorization: `Bearer ${this.token}`,
                "Content-Type": "application/json",
                ...(init.headers || {}),
            },
            cache: "no-store",
        });
        const text = await res.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        if (!res.ok || (json && json.success === false)) {
            const err = json?.errors?.[0]?.message || `Cloudflare HTTP ${res.status}`;
            throw new Error(err);
        }
        return json;
    }

    async verify(): Promise<{ ok: boolean; message: string }> {
        // Two layers: the token must be active, and it must actually see zones
        // with DNS permissions. A token that passes the first check but has no
        // zone access would only fail later, mid-apply.
        try {
            await this.api("/user/tokens/verify");
        }
        catch (e) {
            return { ok: false, message: (e as Error).message };
        }
        try {
            const json = await this.api("/zones?per_page=1");
            const zones = Array.isArray(json?.result) ? json.result : [];
            if (!zones.length)
                return { ok: false, message: "The token is active but has access to no DNS zones. Grant it access to your zone with Zone:DNS:Edit." };
            return { ok: true, message: "Cloudflare token is valid and can read zones." };
        }
        catch (e) {
            return { ok: false, message: `The token is active but zone access failed: ${(e as Error).message}` };
        }
    }

    async findZone(domain: string): Promise<DnsZone | null> {
        const normalized = String(domain ?? "").trim().toLowerCase().replace(/\.+$/, "");
        if (!normalized)
            return null;
        const labels = normalized.split(".").filter(Boolean);
        for (let i = 0; i <= labels.length - 2; i++) {
            const candidate = labels.slice(i).join(".");
            const json = await this.api(`/zones?name=${encodeURIComponent(candidate)}`);
            const zone = (json?.result || [])[0];
            if (zone)
                return { id: String(zone.id), name: String(zone.name) };
        }
        return null;
    }

    private mapRemoteRecord(r: any): RemoteRecord {
        const srv = r.data && typeof r.data === "object" && String(r.type).toUpperCase() === "SRV" ? r.data : undefined;
        return {
            id: String(r.id),
            record_type: String(r.type),
            name: String(r.name),
            content: typeof r.content === "string" && r.content ? r.content : srv?.target ? String(srv.target) : String(r.content ?? ""),
            priority: typeof r.priority === "number" ? r.priority : typeof srv?.priority === "number" ? srv.priority : undefined,
            proxied: typeof r.proxied === "boolean" ? r.proxied : undefined,
            srv: srv ? {
                service: srv.service !== undefined ? String(srv.service) : undefined,
                proto: srv.proto !== undefined ? String(srv.proto) : undefined,
                priority: typeof srv.priority === "number" ? srv.priority : undefined,
                weight: typeof srv.weight === "number" ? srv.weight : undefined,
                port: typeof srv.port === "number" ? srv.port : undefined,
                target: srv.target !== undefined ? String(srv.target) : undefined,
            } : undefined,
        };
    }

    async listRecords(zoneId: string): Promise<RemoteRecord[]> {
        // Cloudflare paginates DNS records (per_page=100). Loop across pages
        // until result_info.total_pages is reached so zones with >100 records
        // are never silently truncated. MAX_PAGES is a safe upper bound against
        // a misbehaving API response.
        const records: RemoteRecord[] = [];
        const MAX_PAGES = 100;
        for (let page = 1; page <= MAX_PAGES; page++) {
            const json = await this.api(`/zones/${zoneId}/dns_records?per_page=100&page=${page}`);
            const result = Array.isArray(json?.result) ? json.result : [];
            for (const r of result)
                records.push(this.mapRemoteRecord(r));
            const totalPages = Number(json?.result_info?.total_pages);
            if (!Number.isFinite(totalPages) || totalPages < 1 || page >= totalPages)
                break;
        }
        return records;
    }

    private payload(record: DesiredRecord): Record<string, any> {
        // SRV records use Cloudflare's structured `data` object; a bare
        // hostname without weight/port is rejected or produces a useless record.
        // Cloudflare's schema (and RFC 2782) require underscore-prefixed service
        // and proto (e.g. "_imaps", "_tcp"); buildRecordPlan stores them
        // unprefixed for the record name, so add the prefix here.
        if (record.record_type === "SRV") {
            const service = record.service ? (record.service.startsWith("_") ? record.service : `_${record.service}`) : "";
            const proto = record.proto ? (record.proto.startsWith("_") ? record.proto : `_${record.proto}`) : "_tcp";
            // Cloudflare's SRV `data` also carries the base name the service is
            // attached to (e.g. "example.com" for "_imaps._tcp.example.com").
            // Derive it by dropping the leading service and proto labels.
            const baseName = record.name.replace(/^_[^.]+\._[^.]+\./, "").replace(/\.$/, "");
            return {
                type: "SRV",
                name: record.name,
                ttl: record.ttl ?? 1,
                data: {
                    name: baseName,
                    service,
                    proto,
                    priority: record.priority ?? 0,
                    weight: record.weight ?? 0,
                    port: record.port ?? 0,
                    target: record.target || record.content,
                },
            };
        }
        const body: Record<string, any> = {
            type: record.record_type,
            name: record.name,
            content: record.content,
            ttl: record.ttl ?? 1,
        };
        if (record.record_type === "MX" && record.priority !== undefined)
            body.priority = record.priority;
        // Never proxy mail records: MX/SRV/CAA must be DNS-only.
        if (record.record_type === "CNAME")
            body.proxied = false;
        return body;
    }

    async createRecord(zoneId: string, record: DesiredRecord): Promise<string> {
        const json = await this.api(`/zones/${zoneId}/dns_records`, { method: "POST", body: JSON.stringify(this.payload(record)) });
        return String(json?.result?.id || "");
    }

    async updateRecord(zoneId: string, remoteId: string, record: DesiredRecord): Promise<void> {
        await this.api(`/zones/${zoneId}/dns_records/${remoteId}`, { method: "PUT", body: JSON.stringify(this.payload(record)) });
    }

    async deleteRecord(zoneId: string, remoteId: string): Promise<void> {
        await this.api(`/zones/${zoneId}/dns_records/${remoteId}`, { method: "DELETE" });
    }
}

export function providerFor(settings: Pick<MailSettings, "dns_provider" | "dns_token">): DnsProvider | null {
    switch ((settings.dns_provider || "").toLowerCase()) {
        case "cloudflare":
            return new CloudflareProvider(settings.dns_token);
        default:
            return null;
    }
}

// Build the desired DNS record set for a domain, given the mail server's
// public hostnames. DKIM is added by the caller once the key is known.
export function buildRecordPlan(input: {
    domain: string;
    mailHost: string;
    publicHost: string;
    dkimSelector?: string;
    dkimKey?: string;
    catchAllReport?: string;
}): DesiredRecord[] {
    const d = input.domain.replace(/\.$/, "");
    const mail = (input.mailHost || "").replace(/\.$/, "");
    const host = (input.publicHost || mail).replace(/\.$/, "");
    const report = input.catchAllReport || `postmaster@${d}`;
    const records: DesiredRecord[] = [];

    if (mail)
        records.push({ record_type: "MX", name: d, content: mail, priority: 10 });

    records.push({ record_type: "TXT", name: d, content: "v=spf1 mx -all" });
    if (mail)
        records.push({ record_type: "TXT", name: mail, content: "v=spf1 a -all" });

    if (input.dkimKey) {
        const selector = input.dkimSelector || "mail";
        records.push({ record_type: "TXT", name: `${selector}._domainkey.${d}`, content: input.dkimKey });
    }

    records.push({ record_type: "TXT", name: `_dmarc.${d}`, content: `v=DMARC1; p=reject; rua=mailto:${report}` });
    records.push({ record_type: "TXT", name: `_smtp._tls.${d}`, content: `v=TLSRPTv1; rua=mailto:${report}` });

    if (host) {
        records.push({ record_type: "CNAME", name: `autoconfig.${d}`, content: host });
        records.push({ record_type: "CNAME", name: `autodiscover.${d}`, content: host });
        records.push({ record_type: "CNAME", name: `mta-sts.${d}`, content: host });
    }

    records.push({ record_type: "TXT", name: `_mta-sts.${d}`, content: "v=STSv1; id=1" });

    if (mail) {
        const srv = (service: string, port: number): DesiredRecord => ({
            record_type: "SRV",
            name: `_${service}._tcp.${d}`,
            content: mail,
            service,
            proto: "tcp",
            priority: 0,
            weight: 0,
            port,
            target: mail,
        });
        records.push(srv("imaps", 993));
        records.push(srv("submissions", 587));
        records.push(srv("pop3s", 995));
    }

    return records;
}
