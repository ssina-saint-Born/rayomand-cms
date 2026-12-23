import { getDb, now, withTransaction } from "../db";
import { emitNotification, emitStaffNotification } from "../notifications";
import { ROLE_RANK } from "../types";
import { notifySubsystemSmsAsync } from "../sms/subsystem-hooks";
import { redactSecrets } from "../sms/ssrf";

// Support tickets, modeled on a help-desk inbox: a ticket carries a subject,
// status, priority and optional order link, plus an ordered thread of messages
// exchanged between the customer and staff. Staff are any user at `editor` rank
// or above; customers may only ever see their own tickets.

export const TICKET_STATUSES = ["open", "pending", "resolved", "closed"] as const;
export const TICKET_PRIORITIES = ["low", "normal", "high"] as const;
export type TicketStatus = typeof TICKET_STATUSES[number];
export type TicketPriority = typeof TICKET_PRIORITIES[number];

export interface TicketMessageRow {
    id: number;
    ticket_id: number;
    author_id: number;
    author_role: "customer" | "support" | "system";
    author_name?: string;
    body: string;
    attachment_ids: number[];
    created_at: string;
}

export interface TicketSummary {
    id: number;
    user_id: number;
    customer_name?: string;
    customer_email?: string;
    subject: string;
    status: TicketStatus;
    priority: TicketPriority;
    order_id: number;
    assigned_to: number;
    last_reply_at: string | null;
    created_at: string;
    updated_at: string;
    message_count: number;
    unread: number;
}

export interface TicketDetail extends TicketSummary {
    messages: TicketMessageRow[];
}

export interface TicketViewer {
    userId: number;
    role: string;
}

function isStaff(role?: string): boolean {
    return !!role && ROLE_RANK[role as keyof typeof ROLE_RANK] >= ROLE_RANK.editor;
}

function parseIds(raw: any): number[] {
    if (Array.isArray(raw)) return raw.map(Number).filter(Boolean);
    try {
        const v = JSON.parse(raw || "[]");
        return Array.isArray(v) ? v.map(Number).filter(Boolean) : [];
    }
    catch {
        return [];
    }
}

async function hydrateSummary(row: any, viewer?: TicketViewer): Promise<TicketSummary> {
    const db = getDb();
    const counts = viewer
        ? await db.one(
            `SELECT COUNT(*)::int AS c,
                    COALESCE(SUM(CASE WHEN m.id > COALESCE(r.last_read_message_id,0) AND m.author_role=$3 THEN 1 ELSE 0 END),0)::int AS unread
             FROM ticket_messages m
             LEFT JOIN ticket_reads r ON r.ticket_id=m.ticket_id AND r.user_id=$2
             WHERE m.ticket_id=$1`,
            row.id, viewer.userId, isStaff(viewer.role) ? "customer" : "support",
        )
        : await db.one(
            "SELECT COUNT(*)::int AS c FROM ticket_messages WHERE ticket_id=$1", row.id,
        );
    let customer: any = null;
    if (row.user_id) {
        customer = (await db.one("SELECT username, email, display_name FROM users WHERE id=$1", row.user_id)) || null;
    }
    return {
        id: Number(row.id),
        user_id: Number(row.user_id),
        customer_name: customer?.display_name || customer?.username || "",
        customer_email: customer?.email || "",
        subject: row.subject,
        status: row.status,
        priority: row.priority,
        order_id: Number(row.order_id),
        assigned_to: Number(row.assigned_to),
        last_reply_at: row.last_reply_at || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
        message_count: Number(counts?.c || 0),
        unread: Number(counts?.unread || 0),
    };
}

export async function listTickets(q: {
    userId?: number;
    viewer?: TicketViewer;
    status?: string;
    priority?: string;
    search?: string;
    page?: number;
    perPage?: number;
} = {}): Promise<{ items: TicketSummary[]; total: number; pages: number }> {
    const db = getDb();
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.userId) {
        where.push(`user_id=$${params.length + 1}`);
        params.push(q.userId);
    }
    if (q.status && q.status !== "any") {
        where.push(`status=$${params.length + 1}`);
        params.push(q.status);
    }
    if (q.priority && q.priority !== "any") {
        where.push(`priority=$${params.length + 1}`);
        params.push(q.priority);
    }
    if (q.search) {
        where.push(`subject ILIKE $${params.length + 1}`);
        params.push(`%${q.search}%`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number(((await db.one(`SELECT COUNT(*) c FROM tickets ${whereSql}`, ...params)) as any).c);
    const perPage = Math.min(Number(q.perPage) || 20, 100);
    const page = Math.max(Number(q.page) || 1, 1);
    const rows = await db.many(
        `SELECT * FROM tickets ${whereSql} ORDER BY COALESCE(last_reply_at, updated_at) DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        ...params, perPage, (page - 1) * perPage,
    );
    return {
        items: await Promise.all(rows.map((row) => hydrateSummary(row, q.viewer))),
        total,
        pages: Math.max(1, Math.ceil(total / perPage)),
    };
}

export async function getTicket(id: number, viewer?: TicketViewer): Promise<TicketDetail | null> {
    const db = getDb();
    const row = await db.one("SELECT * FROM tickets WHERE id=$1", id);
    if (!row) return null;
    if (viewer && !isStaff(viewer.role) && Number(row.user_id) !== viewer.userId)
        throw Object.assign(new Error("Forbidden"), { status: 403 });
    const summary = await hydrateSummary(row, viewer);
    const msgs = await db.many("SELECT * FROM ticket_messages WHERE ticket_id=$1 ORDER BY id ASC", id);
    const messages: TicketMessageRow[] = [];
    for (const m of msgs) {
        let name = "";
        if (m.author_id) {
            const u = await db.one("SELECT display_name, username FROM users WHERE id=$1", m.author_id);
            name = u?.display_name || u?.username || "";
        }
        messages.push({
            id: Number(m.id),
            ticket_id: Number(m.ticket_id),
            author_id: Number(m.author_id),
            author_role: m.author_role,
            author_name: name || (m.author_role === "system" ? "System" : ""),
            body: m.body,
            attachment_ids: parseIds(m.attachment_ids),
            created_at: m.created_at,
        });
    }
    if (viewer) {
        await db.execute(
            `INSERT INTO ticket_reads (ticket_id,user_id,last_read_message_id,read_at)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (ticket_id,user_id) DO UPDATE SET
                last_read_message_id=GREATEST(ticket_reads.last_read_message_id,EXCLUDED.last_read_message_id),
                read_at=EXCLUDED.read_at`,
            id, viewer.userId, messages.at(-1)?.id || 0, now(),
        );
    }
    return { ...summary, unread: viewer ? 0 : summary.unread, messages };
}

export async function createTicket(input: {
    userId: number;
    subject: string;
    body: string;
    orderId?: number | string;
    priority?: string;
}): Promise<TicketDetail> {
    const subject = String(input.subject || "").trim();
    const body = String(input.body || "").trim();
    if (subject.length < 3 || subject.length > 200) throw new Error("Subject must be between 3 and 200 characters.");
    if (body.length < 5 || body.length > 5000) throw new Error("Message must be between 5 and 5000 characters.");
    const priority = (TICKET_PRIORITIES as readonly string[]).includes(input.priority || "") ? input.priority! : "normal";
    const id = await withTransaction(async () => {
        const db = getDb();
        const t = now();
        const requestedOrder = String(input.orderId ?? "").trim();
        let orderId = 0;
        if (requestedOrder) {
            const order = await db.one(
                "SELECT id FROM orders WHERE customer_id=$1 AND (number=$2 OR id=$3) LIMIT 1",
                input.userId, requestedOrder, Number(requestedOrder) || -1,
            );
            if (!order) throw Object.assign(new Error("Order not found."), { status: 404 });
            orderId = Number(order.id);
        }
        const r = await db.execute(
            `INSERT INTO tickets (user_id,subject,status,priority,order_id,assigned_to,last_reply_at,created_at,updated_at)
             VALUES ($1,$2,'open',$3,$4,0,$5,$5,$5) RETURNING id`,
            input.userId, subject, priority, orderId, t,
        );
        const ticketId = Number(r.id);
        await db.execute(
            `INSERT INTO ticket_messages (ticket_id,author_id,author_role,body,attachment_ids,created_at)
             VALUES ($1,$2,'customer',$3,'[]',$4)`,
            ticketId, input.userId, body, t,
        );
        return ticketId;
    });
    void emitNotification({
        userId: input.userId,
        kind: "ticket.created",
        title: "Ticket opened",
        body: "We received your request and will reply soon.",
        url: `/account?ticket=${id}`,
    }).catch(() => {});
    notifySubsystemSmsAsync({
        subsystem: "tickets",
        userId: input.userId,
        title: "Ticket opened",
        body: `Ticket #${id}: ${subject.slice(0, 100)} — we received your request.`,
        eventKey: "ticket.created",
    });
    return (await getTicket(id))!;
}

const TICKET_SMS_FANOUT_CAP = 5;

function notifyTicketStaffSmsAsync(ticketId: number, assignedTo: number, subject: string): void {
    void (async () => {
        try {
            let ids: number[] = [];
            if (assignedTo > 0) {
                ids = [assignedTo];
            }
            else {
                const rows = await getDb().many(
                    "SELECT id FROM users WHERE role IN ('administrator','editor') ORDER BY id LIMIT $1",
                    TICKET_SMS_FANOUT_CAP,
                );
                ids = rows
                    .map((r: any) => Number(r.id))
                    .filter((n: number) => Number.isInteger(n) && n > 0)
                    .slice(0, TICKET_SMS_FANOUT_CAP);
            }
            const body = `Ticket #${ticketId}: ${subject.slice(0, 100)} — customer replied.`;
            for (const userId of ids) {
                notifySubsystemSmsAsync({
                    subsystem: "tickets",
                    userId,
                    title: "Customer replied",
                    body,
                    eventKey: "ticket.customer_reply",
                });
            }
        }
        catch (e: any) {
            console.error("[rayomand:sms-hooks] ticket staff lookup failed:", redactSecrets(String(e?.message || e || "unknown error")));
        }
    })();
}

export async function addTicketMessage(input: {
    ticketId: number;
    authorId: number;
    authorRole: "customer" | "support" | "system";
    body: string;
    attachmentIds?: number[];
}): Promise<TicketDetail> {
    const body = String(input.body || "").trim();
    if (body.length < 1 || body.length > 5000) throw new Error("Message must be between 1 and 5000 characters.");
    const row = await getDb().one("SELECT * FROM tickets WHERE id=$1", input.ticketId);
    if (!row) throw new Error("Ticket not found.");
    await withTransaction(async () => {
        const db = getDb();
        const t = now();
        await db.execute(
            `INSERT INTO ticket_messages (ticket_id,author_id,author_role,body,attachment_ids,created_at)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            input.ticketId, input.authorId, input.authorRole, body, JSON.stringify(input.attachmentIds || []), t,
        );
        // A staff reply moves an open ticket to pending; a customer reply
        // reopens a pending/resolved ticket.
        let nextStatus = row.status;
        if (input.authorRole === "support" && row.status === "open") nextStatus = "pending";
        if (input.authorRole === "customer" && (row.status === "pending" || row.status === "resolved")) nextStatus = "open";
        await db.execute("UPDATE tickets SET last_reply_at=$1, updated_at=$1, status=$2 WHERE id=$3", t, nextStatus, input.ticketId);
    });
    if (input.authorRole === "support") {
        void emitNotification({
            userId: Number(row.user_id),
            kind: "ticket.reply",
            title: `New reply on your ticket`,
            body: "Support replied to your ticket.",
            url: `/account?ticket=${input.ticketId}`,
        }).catch(() => {});
        notifySubsystemSmsAsync({
            subsystem: "tickets",
            userId: Number(row.user_id),
            title: "New reply on your ticket",
            body: `Ticket #${input.ticketId}: ${String(row.subject || "").slice(0, 100)} — support replied.`,
            eventKey: "ticket.reply",
        });
    }
    else if (input.authorRole === "customer") {
        const notice = {
            kind: "ticket.customer_reply",
            title: "Customer replied",
            body: "A customer added a message to their ticket.",
            url: `/studio/support`,
            level: "warning" as const,
        };
        if (Number(row.assigned_to) > 0) {
            void emitNotification({ ...notice, userId: Number(row.assigned_to) }).catch(() => {});
        }
        else {
            void emitStaffNotification(notice).catch(() => {});
        }
        notifyTicketStaffSmsAsync(input.ticketId, Number(row.assigned_to) || 0, String(row.subject || ""));
    }
    return (await getTicket(input.ticketId))!;
}

export async function setTicketStatus(id: number, status: string, _actorId: number): Promise<TicketDetail> {
    if (!(TICKET_STATUSES as readonly string[]).includes(status)) throw new Error("Invalid ticket status.");
    const row = await getDb().one("SELECT id FROM tickets WHERE id=$1", id);
    if (!row) throw new Error("Ticket not found.");
    await getDb().execute("UPDATE tickets SET status=$1, updated_at=$2 WHERE id=$3", status, now(), id);
    return (await getTicket(id))!;
}

export async function assignTicket(id: number, staffId: number): Promise<TicketDetail> {
    const db = getDb();
    const ticket = await db.one("SELECT id FROM tickets WHERE id=$1", id);
    if (!ticket) throw new Error("Ticket not found.");
    const assignee = Number(staffId) || 0;
    if (assignee) {
        const staff = await db.one(
            "SELECT id FROM users WHERE id=$1 AND role IN ('editor','administrator')",
            assignee,
        );
        if (!staff) throw new Error("Invalid assignee.");
    }
    await db.execute("UPDATE tickets SET assigned_to=$1, updated_at=$2 WHERE id=$3", assignee, now(), id);
    return (await getTicket(id))!;
}

export async function setTicketPriority(id: number, priority: string): Promise<TicketDetail> {
    if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) throw new Error("Invalid priority.");
    await getDb().execute("UPDATE tickets SET priority=$1, updated_at=$2 WHERE id=$3", priority, now(), id);
    return (await getTicket(id))!;
}

export async function listTicketStaff() {
    return getDb().many(
        "SELECT id,username,email,display_name FROM users WHERE role IN ('editor','administrator') ORDER BY display_name,username,id",
    );
}

export async function unreadTicketCount(userId: number, role = "customer"): Promise<number> {
    const staff = isStaff(role);
    const r = await getDb().one(
        `SELECT COUNT(*)::int AS n
         FROM ticket_messages m
         JOIN tickets t ON t.id=m.ticket_id
         LEFT JOIN ticket_reads r ON r.ticket_id=m.ticket_id AND r.user_id=$1
         WHERE ${staff ? "" : "t.user_id=$1 AND"} m.author_role=$2
           AND m.id > COALESCE(r.last_read_message_id,0)`,
        userId, staff ? "customer" : "support",
    );
    return Number(r?.n || 0);
}

export async function openTicketCount(): Promise<number> {
    const r = (await getDb().one("SELECT COUNT(*)::int AS n FROM tickets WHERE status IN ('open','pending')")) as any;
    return Number(r?.n || 0);
}
