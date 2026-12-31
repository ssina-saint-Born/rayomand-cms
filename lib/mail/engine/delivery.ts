import { promises as dns } from "node:dns";
import net from "node:net";
import tls from "node:tls";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { getDb, now } from "../../db";
import { getMailSettings, getMaxMessageBytes, logMailEvent } from "../settings";
import { appendMessage, folderByName, QuotaExceededError } from "./store";
import { messagePath, resolveStored } from "./paths";
import { parseMessage } from "./mime";
import { resolveRecipients, isLocalAddress, isLocalDomain } from "./accounts";
import { signMessage } from "./dkim";
import { domainOf } from "./address";
import { readFile } from "node:fs/promises";

// Delivery: store locally, or queue for remote transport. The queue is the only
// thing the SMTP daemon and the CMS webmail share, so a message sent from the
// webmail and one relayed from the internet follow the same path.

const MAX_ATTEMPTS = 12;
const RETRY_DELAYS_MIN = [1, 5, 15, 30, 60, 120, 240, 480, 720, 1440];

// A score at or above this counts as spam; what happens then is the
// operator's spam_action setting (mark / move / reject).
export const SPAM_SCORE_THRESHOLD = 5;

export interface InboundResult {
    delivered: number;
    rejected: string[];
    // Recipients whose mailbox was full. Reported separately so the SMTP daemon
    // can answer 552 only when nothing at all was stored.
    quotaRejected: string[];
    spamScore: number;
}

// Store a message for every local recipient of the envelope. Recipients that
// are not local are ignored here (the SMTP daemon only accepts local ones on
// port 25, and the submission port queues remote ones itself).
export async function deliverLocally(input: {
    raw: Buffer;
    envelopeTo: string[];
    spamScore?: number;
    authResults?: string;
    /**
     * Submission path (webmail / authenticated SMTP) sets this: a full mailbox
     * must surface as an error to the sender instead of being skipped silently.
     * Inbound port-25 delivery leaves it off so one full recipient cannot cost
     * the others their copy.
     */
    strictQuota?: boolean;
}): Promise<InboundResult> {
    const parsed = await parseMessage(input.raw);
    const settings = await getMailSettings();
    let delivered = 0;
    const rejected: string[] = [];
    const quotaRejected: string[] = [];
    const seen = new Set<string>();

    for (const rcpt of input.envelopeTo) {
        const targets = await resolveRecipients(rcpt);
        if (!targets.length) {
            rejected.push(rcpt);
            continue;
        }
        for (const account of targets) {
            if (seen.has(`${account.id}|${rcpt}`))
                continue;
            seen.add(`${account.id}|${rcpt}`);
            const inbox = await folderByName(account.id, "INBOX");
            if (!inbox) {
                rejected.push(rcpt);
                continue;
            }
            const junk = await folderByName(account.id, "Junk");
            const score = input.spamScore || 0;
            // Only "move" relocates spam; "mark" keeps it in the Inbox (the
            // headers are stamped by the SMTP daemon). "reject" is refused
            // earlier, at DATA time, so it never reaches this point.
            const target = settings.spam_action === "move" && score >= SPAM_SCORE_THRESHOLD && junk ? junk : inbox;
            try {
                await appendMessage({
                    accountId: account.id,
                    folderId: target.id,
                    raw: input.raw,
                    meta: {
                        messageId: parsed.messageId,
                        inReplyTo: parsed.inReplyTo,
                        refs: parsed.references.join(" "),
                        from: parsed.from,
                        to: parsed.to,
                        cc: parsed.cc,
                        bcc: parsed.bcc,
                        replyTo: parsed.replyTo,
                        subject: parsed.subject,
                        sentAt: parsed.date.toISOString(),
                        snippet: parsed.snippet,
                        hasAttachments: parsed.attachments.length > 0,
                        spamScore: score,
                        authResults: input.authResults || "",
                    },
                });
                delivered++;
            }
            catch (error) {
                if (!(error instanceof QuotaExceededError))
                    throw error;
                if (input.strictQuota)
                    throw error;
                // One full mailbox must not abort the whole loop: the remaining
                // recipients would silently lose the message while the sender was
                // told the transaction failed. Record it and carry on.
                quotaRejected.push(account.address);
                await logMailEvent("delivery", "Mailbox full; recipient skipped", { mailbox: account.address, recipient: rcpt, quotaMb: error.quotaMb }, "warning");
            }
        }
    }
    return { delivered, rejected, quotaRejected, spamScore: input.spamScore || 0 };
}

// ── Outbound ─────────────────────────────────────────────────────────────────
export interface QueueInput {
    accountId: number;
    envelopeFrom: string;
    envelopeTo: string[];
    raw: Buffer;
    signDomain?: { domain: string; selector: string; privateKey: string };
}

// Queue one message per recipient. Local recipients are delivered immediately
// and never touch the network. Remote recipients get a row the worker picks up.
export async function submitOutgoing(input: QueueInput): Promise<{ queued: number; deliveredLocal: number }> {
    let raw = input.raw;
    // Enforce the configured size limit before anything is written or queued.
    const limitBytes = await getMaxMessageBytes();
    if (raw.length > limitBytes)
        throw new Error(`Message exceeds the ${Math.round(limitBytes / 1048576)} MB limit.`);
    if (input.signDomain && input.signDomain.privateKey) {
        const signed = await signMessage(raw, input.signDomain);
        if (!signed.signed)
            await logMailEvent("dkim", "Signing failed; sending unsigned", signed.error || "", "warn");
        raw = signed.raw;
    }

    let queued = 0;
    let deliveredLocal = 0;
    for (const rcpt of input.envelopeTo) {
        if (await isLocalAddress(rcpt)) {
            // Outbound submission: a full recipient mailbox is an error the
            // sender must see, not a recipient to skip.
            await deliverLocally({ raw, envelopeTo: [rcpt], strictQuota: true });
            deliveredLocal++;
            continue;
        }
        const id = randomUUID();
        const { absolute, relative } = messagePath(input.accountId, id);
        await writeFile(absolute, raw, { mode: 0o600 });
        await getDb().execute(
            `INSERT INTO mail_outbox (account_id,envelope_from,envelope_to,raw_path,status,attempts,next_attempt_at,created_at)
             VALUES ($1,$2,$3,$4,'queued',0,$5,$5)`,
            input.accountId, input.envelopeFrom, rcpt, relative, now(),
        );
        queued++;
    }

    if (queued || deliveredLocal)
        await saveToSent(input.accountId, raw);
    return { queued, deliveredLocal };
}

export interface OutboxRow {
    id: number;
    account_id: number;
    envelope_from: string;
    envelope_to: string;
    raw_path: string;
    status: string;
    attempts: number;
    next_attempt_at: string;
    last_error: string;
}

export async function dueOutbox(limit = 20): Promise<OutboxRow[]> {
    const rows = await getDb().many(
        "SELECT * FROM mail_outbox WHERE status='queued' AND next_attempt_at <= $1 ORDER BY id ASC LIMIT $2",
        now(), limit,
    );
    return rows as OutboxRow[];
}

// Process the queue once. Returns how many messages were attempted.
let outboxRunning = false;

export async function processOutbox(limit = 20): Promise<number> {
    if (outboxRunning)
        return 0;
    outboxRunning = true;
    try {
        const rows = await dueOutbox(limit);
        for (const row of rows)
            await attemptDelivery(row);
        return rows.length;
    }
    finally {
        outboxRunning = false;
    }
}

async function attemptDelivery(row: OutboxRow): Promise<void> {
    const db = getDb();
    let raw: Buffer;
    try {
        raw = await readFile(resolveStored(row.raw_path));
    }
    catch (error) {
        await db.execute("UPDATE mail_outbox SET status='failed', last_error=$1 WHERE id=$2", `Message file is missing: ${(error as Error).message}`, row.id);
        return;
    }
    try {
        await deliverRemote(row.envelope_from, row.envelope_to, raw);
        await db.execute("UPDATE mail_outbox SET status='sent', sent_at=$1, attempts=attempts+1 WHERE id=$2", now(), row.id);
        await logMailEvent("delivery", `Delivered to ${row.envelope_to}`, { id: row.id });
    }
    catch (error) {
        const attempts = row.attempts + 1;
        const message = (error as Error).message;
        if (attempts >= MAX_ATTEMPTS) {
            await db.execute("UPDATE mail_outbox SET status='failed', attempts=attempts+1, last_error=$1 WHERE id=$2", message, row.id);
            await logMailEvent("delivery", `Giving up on ${row.envelope_to}`, message, "error");
            return;
        }
        const delay = RETRY_DELAYS_MIN[Math.min(attempts - 1, RETRY_DELAYS_MIN.length - 1)] * 60_000;
        const next = new Date(Date.now() + delay).toISOString();
        await db.execute("UPDATE mail_outbox SET attempts=attempts+1, next_attempt_at=$1, last_error=$2 WHERE id=$3", next, message, row.id);
        await logMailEvent("delivery", `Retry ${attempts} for ${row.envelope_to}`, message, "warn");
    }
}

// ── SMTP client ──────────────────────────────────────────────────────────────
async function mxFor(domain: string): Promise<Array<{ host: string; priority: number }>> {
    try {
        const records = await dns.resolveMx(domain);
        if (records.length)
            return records.map((r) => ({ host: r.exchange, priority: r.priority })).sort((a, b) => a.priority - b.priority);
    }
    catch { /* fall through to A record */ }
    // RFC 5321: no MX means try the host itself.
    return [{ host: domain, priority: 0 }];
}

async function deliverRemote(from: string, to: string, raw: Buffer): Promise<void> {
    const hosts = await mxFor(domainOf(to));
    let lastError: Error | null = null;
    for (const entry of hosts) {
        try {
            await smtpTransaction(entry.host, from, to, raw);
            return;
        }
        catch (error) {
            lastError = error as Error;
        }
    }
    throw new Error(lastError ? lastError.message : "No mail exchanger answered.");
}

const HOSTNAME_FALLBACK = "localhost";

async function smtpTransaction(host: string, from: string, to: string, raw: Buffer): Promise<void> {
    const helo = (await getMailSettings()).mail_hostname || HOSTNAME_FALLBACK;
    const port = 25;
    const timeoutMs = 30_000;

    const socket = await connectWithStartTls(host, port, timeoutMs);
    try {
        const session = new SmtpSession(socket, timeoutMs);
        await session.expect(220);
        await session.command(`EHLO ${helo}`, 250);
        // Opportunistic TLS when offered.
        if (session.supports("STARTTLS") && !session.secure) {
            await session.startTls(host);
            await session.command(`EHLO ${helo}`, 250);
        }
        await session.command(`MAIL FROM:<${from}>`, 250);
        await session.command(`RCPT TO:<${to}>`, [250, 251]);
        await session.command("DATA", 354);
        await session.data(raw);
        await session.command("QUIT", [221, 250], true);
    }
    finally {
        socket.destroy();
    }
}

const NET_ERROR_MAX_LENGTH = 400;
const IPV4_FALLBACK_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL", "EAFNOSUPPORT"]);

function formatNetErrorItem(error: unknown): string {
    if (typeof error === "string")
        return error.trim();
    if (error === null || typeof error !== "object")
        return error === null || error === undefined ? "" : String(error).trim();
    const err = error as { code?: unknown; message?: unknown; address?: unknown; port?: unknown };
    const code = typeof err.code === "string" ? err.code.trim() : "";
    const message = typeof err.message === "string" ? err.message.trim() : "";
    const address = typeof err.address === "string" ? err.address.trim() : "";
    const port = typeof err.port === "number" || typeof err.port === "string" ? String(err.port).trim() : "";
    const target = address ? (port ? `${address}:${port}` : address) : (port ? `port ${port}` : "");
    const detail = [code, message].filter(Boolean).join(": ");
    return [detail, target].filter(Boolean).join(" ");
}

function formatNetError(error: unknown): string {
    const err = error !== null && typeof error === "object"
        ? error as { errors?: unknown; name?: unknown }
        : null;
    const aggregate = error instanceof AggregateError || (err !== null && Array.isArray(err.errors));
    let text = "";
    if (aggregate && err && Array.isArray(err.errors) && err.errors.length)
        text = err.errors.map(formatNetErrorItem).filter(Boolean).join("; ");
    if (!text && aggregate) {
        const name = err && typeof err.name === "string" ? err.name.trim() : "";
        text = name || "AggregateError";
    }
    if (!text)
        text = formatNetErrorItem(error);
    if (!text && err) {
        const name = typeof err.name === "string" ? err.name.trim() : "";
        text = name || "Network error";
    }
    if (!text)
        text = "Network error";
    return text.length > NET_ERROR_MAX_LENGTH ? `${text.slice(0, NET_ERROR_MAX_LENGTH - 3)}...` : text;
}

function shouldTryIpv6Fallback(error: unknown): boolean {
    if (error === null || typeof error !== "object")
        return false;
    const err = error as { code?: unknown; errors?: unknown; cause?: unknown };
    if (typeof err.code === "string" && IPV4_FALLBACK_CODES.has(err.code))
        return true;
    if (Array.isArray(err.errors) && err.errors.some(shouldTryIpv6Fallback))
        return true;
    return err.cause !== undefined && shouldTryIpv6Fallback(err.cause);
}

function connectOnce(host: string, port: number, timeoutMs: number, family?: 4 | 6): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port, family });
        socket.setTimeout(timeoutMs);
        const onTimeout = () => { socket.destroy(); reject(new Error(`Connection to ${host} timed out.`)); };
        socket.once("connect", () => {
            // The connect timeout must not survive into the SMTP session: otherwise
            // an idle period between commands destroys a live connection.
            socket.setTimeout(0);
            socket.off("timeout", onTimeout);
            resolve(socket);
        });
        socket.once("timeout", onTimeout);
        socket.once("error", (error) => {
            socket.destroy();
            reject(new Error(`${host}: ${formatNetError(error)}`, { cause: error }));
        });
    });
}

async function connectWithStartTls(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
    try {
        return await connectOnce(host, port, timeoutMs, 4);
    }
    catch (error) {
        if (!shouldTryIpv6Fallback(error))
            throw error;
        try {
            return await connectOnce(host, port, timeoutMs, 6);
        }
        catch (fallbackError) {
            throw new Error(`${formatNetError(error)}; IPv6 fallback: ${formatNetError(fallbackError)}`);
        }
    }
}

interface SmtpWaiter {
    resolve: (line: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

// Small line-oriented SMTP client used only for outbound relay.
export class SmtpSession {
    private buffer = "";
    private lines: string[] = [];
    private waiters: SmtpWaiter[] = [];
    private fatalError: Error | null = null;
    private stage = "banner";
    secure = false;

    private readonly handleData = (chunk: string) => this.onData(chunk);
    private readonly handleError = (error: Error) => {
        this.failPending(new Error(`Remote server error during ${this.stage}: ${formatNetError(error)}`));
    };
    private readonly handleClose = () => {
        this.failPending(new Error(`Remote server closed connection during ${this.stage}.`));
    };
    private readonly handleEnd = () => {
        this.failPending(new Error(`Remote server closed connection during ${this.stage}.`));
    };

    constructor(private socket: net.Socket, private timeoutMs: number) {
        this.attachSocket(socket);
    }

    private attachSocket(socket: net.Socket): void {
        this.socket = socket;
        socket.setEncoding("utf8");
        socket.on("data", this.handleData);
        socket.on("error", this.handleError);
        socket.on("close", this.handleClose);
        socket.on("end", this.handleEnd);
    }

    private detachSocket(socket: net.Socket): void {
        socket.off("data", this.handleData);
        socket.off("error", this.handleError);
        socket.off("close", this.handleClose);
        socket.off("end", this.handleEnd);
    }

    private failPending(error: Error): void {
        if (!this.fatalError)
            this.fatalError = error;
        const waiters = this.waiters;
        this.waiters = [];
        for (const waiter of waiters) {
            clearTimeout(waiter.timer);
            waiter.reject(error);
        }
    }

    private onData(chunk: string): void {
        this.buffer += chunk;
        let index: number;
        while ((index = this.buffer.indexOf("\r\n")) !== -1) {
            const line = this.buffer.slice(0, index);
            this.buffer = this.buffer.slice(index + 2);
            const waiter = this.waiters.shift();
            if (waiter) {
                clearTimeout(waiter.timer);
                waiter.resolve(line);
            }
            else {
                // A multi-line reply can arrive in one chunk while readReply is
                // only waiting for its first line. Queue the rest instead of
                // dropping them, or the next readLine() times out.
                this.lines.push(line);
            }
        }
    }

    private readLine(): Promise<string> {
        // Lines already received (including the final reply of a server that
        // closed right after sending it) win over a later close/error.
        if (this.lines.length > 0)
            return Promise.resolve(this.lines.shift()!);
        if (this.fatalError)
            return Promise.reject(this.fatalError);
        return new Promise((resolve, reject) => {
            let waiter: SmtpWaiter;
            const timer = setTimeout(() => {
                this.waiters = this.waiters.filter((w) => w !== waiter);
                reject(new Error(`Timed out waiting for remote server response during ${this.stage}.`));
            }, this.timeoutMs);
            waiter = { resolve, reject, timer };
            this.waiters.push(waiter);
        });
    }

    private async readReply(): Promise<{ code: number; lines: string[] }> {
        const lines: string[] = [];
        let code = 0;
        for (;;) {
            const line = await this.readLine();
            lines.push(line);
            const match = /^(\d{3})([ -])/.exec(line);
            if (!match) {
                if (lines.length === 1)
                    continue;
                break;
            }
            code = Number(match[1]);
            if (match[2] === " ")
                break;
        }
        return { code, lines };
    }

    supports(feature: string): boolean {
        return this.ehloFeatures.some((f) => f.toUpperCase().startsWith(feature.toUpperCase()));
    }

    private ehloFeatures: string[] = [];

    private stageForCommand(line: string): string {
        const verb = line.trim().split(/\s+/, 1)[0];
        return verb ? verb.toUpperCase() : this.stage;
    }

    async expect(code: number | number[]): Promise<void> {
        const { code: got, lines } = await this.readReply();
        const allowed = Array.isArray(code) ? code : [code];
        if (!allowed.includes(got))
            throw new Error(lines.join(" ").slice(0, 200) || `Unexpected reply ${got}`);
    }

    async command(line: string, expect: number | number[], quiet = false): Promise<void> {
        this.stage = this.stageForCommand(line);
        this.socket.write(line + "\r\n");
        const { code, lines } = await this.readReply();
        const allowed = Array.isArray(expect) ? expect : [expect];
        if (!allowed.includes(code))
            throw new Error(lines.join(" ").slice(0, 200) || `Unexpected reply ${code}`);
        if (line.startsWith("EHLO")) {
            this.ehloFeatures = lines.slice(1).map((l) => l.slice(4).trim()).filter(Boolean);
        }
        void quiet;
    }

    async data(raw: Buffer): Promise<void> {
        this.stage = "DATA";
        // Dot-stuff lines that begin with a period.
        const body = raw.toString("binary").replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
        this.socket.write(body + "\r\n.\r\n", "binary");
        await this.expect(250);
    }

    async startTls(host: string): Promise<void> {
        this.stage = "STARTTLS";
        this.socket.write("STARTTLS\r\n");
        await this.expect(220);
        const oldSocket = this.socket;
        this.detachSocket(oldSocket);
        // Hold the raw socket so no plaintext bytes are consumed without a
        // listener during the TLS handshake, and drop any pre-TLS leftovers.
        oldSocket.pause();
        this.buffer = "";
        this.lines = [];
        const secured = await new Promise<tls.TLSSocket>((resolve, reject) => {
            const onError = (error: Error) => {
                tlsSocket.destroy();
                reject(new Error(`TLS with ${host} failed: ${formatNetError(error)}`));
            };
            const tlsSocket: tls.TLSSocket = tls.connect({ socket: oldSocket, servername: host }, () => {
                tlsSocket.off("error", onError);
                resolve(tlsSocket);
            });
            tlsSocket.once("error", onError);
        });
        this.attachSocket(secured as unknown as net.Socket);
        this.secure = true;
    }
}

// Save a copy of a sent message in the sender's Sent folder.
export async function saveToSent(accountId: number, raw: Buffer, seen = true): Promise<void> {
    const folder = await folderByName(accountId, "Sent");
    if (!folder)
        return;
    const parsed = await parseMessage(raw);
    await appendMessage({
        accountId,
        folderId: folder.id,
        raw,
        flags: { seen },
        meta: {
            messageId: parsed.messageId,
            inReplyTo: parsed.inReplyTo,
            refs: parsed.references.join(" "),
            from: parsed.from,
            to: parsed.to,
            cc: parsed.cc,
            bcc: parsed.bcc,
            replyTo: parsed.replyTo,
            subject: parsed.subject,
            sentAt: parsed.date.toISOString(),
            snippet: parsed.snippet,
            hasAttachments: parsed.attachments.length > 0,
        },
    });
}

export async function isLocalRecipient(address: string): Promise<boolean> {
    if (await isLocalAddress(address))
        return true;
    return isLocalDomain(domainOf(address));
}
