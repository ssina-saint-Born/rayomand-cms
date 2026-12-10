// Store-side license records. The storefront is the authority for a serial:
// it knows the purchase, how many sites the buyer paid for, and where the
// license has been activated. Activation binds one site (host + install
// fingerprint) and mints a short-lived, single-use download token for it.
//
// Persistence is a plain JSON file so a small shop can run this next to its
// existing checkout; a production shop swaps this module for its own database
// without touching the HTTP contract in server.ts.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SerialRecord {
    /** the serial string handed to the buyer */
    serial: string;
    /** product id the package belongs to (folder name under packages/) */
    product: string;
    /** theme slug inside the package */
    theme: string;
    /** buyer email, for support lookups */
    buyer: string;
    /** number of sites the purchase covers (default 1) */
    sites: number;
    issued_at: string;
    revoked: boolean;
    revoked_at?: string;
    activations: ActivationRecord[];
}

export interface ActivationRecord {
    host: string;
    fingerprint: string;
    at: string;
    token_id: string;
}

export interface StoreData {
    serials: SerialRecord[];
}

export interface IssueOptions {
    product: string;
    theme?: string;
    buyer?: string;
    sites?: number;
    serial?: string;
}

const SERIAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomSerial(): string {
    const group = () => Array.from(crypto.randomBytes(5), (b) => SERIAL_ALPHABET[b % SERIAL_ALPHABET.length]).join("");
    return `RAY-${group()}-${group()}-${group()}`;
}

/** Normalise anything the buyer pasted: strip spaces, uppercase, re-group. */
export function normalizeSerial(input: string): string {
    const compact = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return compact.startsWith("RAY")
        ? `RAY-${compact.slice(3, 8)}-${compact.slice(8, 13)}-${compact.slice(13, 18)}`
        : compact;
}

export class LicenseStore {
    constructor(private readonly file: string) {}

    private read(): StoreData {
        try {
            const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
            if (parsed && Array.isArray(parsed.serials)) return parsed as StoreData;
        }
        catch { /* a missing or unreadable file means an empty store */ }
        return { serials: [] };
    }

    private write(data: StoreData): void {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const temporary = `${this.file}.tmp-${process.pid}`;
        fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
        fs.renameSync(temporary, this.file);
        fs.chmodSync(this.file, 0o600);
    }

    issue(options: IssueOptions): SerialRecord {
        const serial = options.serial || randomSerial();
        const data = this.read();
        if (data.serials.some((record) => record.serial === serial))
            throw new Error(`Serial ${serial} already exists in the store.`);
        const record: SerialRecord = {
            serial,
            product: options.product,
            theme: options.theme || options.product,
            buyer: options.buyer || "",
            sites: Math.max(1, Number(options.sites) || 1),
            issued_at: new Date().toISOString(),
            revoked: false,
            activations: [],
        };
        data.serials.push(record);
        this.write(data);
        return record;
    }

    revoke(serial: string): SerialRecord {
        const data = this.read();
        const record = data.serials.find((item) => item.serial === normalizeSerial(serial));
        if (!record) throw new Error(`Serial ${serial} is not in the store.`);
        record.revoked = true;
        record.revoked_at = new Date().toISOString();
        this.write(data);
        return record;
    }

    find(serial: string): SerialRecord | null {
        const normalized = normalizeSerial(serial);
        return this.read().serials.find((item) => item.serial === normalized) || null;
    }

    list(): SerialRecord[] {
        return this.read().serials;
    }

    /** Bind one more activation, or record the same site returning again. */
    addActivation(serial: string, activation: Omit<ActivationRecord, "at">): SerialRecord {
        const data = this.read();
        const record = data.serials.find((item) => item.serial === normalizeSerial(serial));
        if (!record) throw new Error(`Serial ${serial} is not in the store.`);
        record.activations.push({ ...activation, at: new Date().toISOString() });
        this.write(data);
        return record;
    }
}

export interface ActivationDecision {
    ok: boolean
    reason?: "serial" | "install_limit" | "revoked";
    message?: string;
}

/** Check whether a serial may activate on (host, fingerprint) right now. */
export function canActivate(record: SerialRecord, host: string, fingerprint: string): ActivationDecision {
    if (record.revoked)
        return { ok: false, reason: "revoked", message: "This serial was revoked by the vendor." };
    const bound = record.activations.filter((item) => item.fingerprint === fingerprint || item.host === host);
    if (bound.length)
        return { ok: true }; // the same site re-arming is allowed
    if (record.activations.length >= record.sites)
        return { ok: false, reason: "install_limit", message: `This serial is already active on ${record.activations.length} site(s) and covers ${record.sites}.` };
    return { ok: true };
}

/** A short-lived, single-use download token for one activation. */
export interface DownloadToken {
    id: string;
    serial: string;
    host: string;
    fingerprint: string;
    product: string;
    expires_at: number;
}

const TOKEN_TTL_MS = 30 * 60 * 1000;

export class DownloadTokens {
    private readonly tokens = new Map<string, DownloadToken>();

    mint(serial: string, host: string, fingerprint: string, product: string): DownloadToken {
        const token: DownloadToken = {
            id: crypto.randomBytes(24).toString("base64url"),
            serial,
            host,
            fingerprint,
            product,
            expires_at: Date.now() + TOKEN_TTL_MS,
        };
        this.tokens.set(token.id, token);
        return token;
    }

    /** Consume a token: one use, inside its lifetime. The site it was minted
     *  for is recorded on the token itself; the request's Host header is the
     *  storefront's own address and says nothing about the buyer's site. */
    consume(id: string): DownloadToken | null {
        const token = this.tokens.get(id);
        if (!token) return null;
        this.tokens.delete(id);
        if (token.expires_at < Date.now()) return null;
        return token;
    }

    get size(): number {
        return this.tokens.size;
    }
}