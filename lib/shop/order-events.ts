import { getDb, now, withTransaction } from "../db";
import { emitNotification, emitStaffNotification } from "../notifications";
import { sendEmail } from "./people";
import { dispatchOrderSms } from "./sms-events";

type OrderEventOrder = {
    id: number;
    number: string | number;
    customer_id?: number | null;
    total: number;
    currency?: string;
    status: string;
    billing?: Record<string, any>;
};

export async function notifyOrderCreated(order: OrderEventOrder): Promise<void> {
    const notice = {
        kind: "order",
        level: "info" as const,
        title: "Order placed",
        body: `Order #${order.number} has been received.`,
        dedupeKey: `order:${order.id}:created`,
    };
    const deliveries: Promise<unknown>[] = [emitStaffNotification({
        ...notice,
        url: `/studio/commerce/orders/${order.id}`,
    })];
    if (Number(order.customer_id || 0) > 0) {
        deliveries.push(emitNotification({
            ...notice,
            userId: Number(order.customer_id),
            url: "/account",
        }));
    }
    await Promise.allSettled(deliveries);
}

async function deliverOrderEvent(
    orderId: number,
    event: string,
    channel: "email" | "sms" | "notification",
    deliver: () => Promise<void>,
): Promise<void> {
    const claimed = await withTransaction(async () => {
        const db = getDb();
        const key = `order-event:${orderId}:${event}:${channel}`;
        await db.one("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", key);
        const timestamp = now();
        const staleBefore = new Date(Date.now() - 5 * 60_000).toISOString();
        return db.one(
            `UPDATE order_event_deliveries
             SET status='sending',attempts=attempts+1,claimed_at=$4,error=''
             WHERE order_id=$1 AND event=$2 AND channel=$3
               AND (status IN ('pending','failed') OR (status='sending' AND claimed_at<$5))
             RETURNING order_id`,
            orderId, event, channel, timestamp, staleBefore,
        );
    });
    if (!claimed) return;
    try {
        await deliver();
        await getDb().execute(
            "UPDATE order_event_deliveries SET status='sent',completed_at=$1,error='' WHERE order_id=$2 AND event=$3 AND channel=$4",
            now(), orderId, event, channel,
        );
    }
    catch (error: any) {
        await getDb().execute(
            "UPDATE order_event_deliveries SET status='failed',completed_at=$1,error=$2 WHERE order_id=$3 AND event=$4 AND channel=$5",
            now(), String(error?.message || error || "Delivery failed.").slice(0, 500), orderId, event, channel,
        ).catch(() => { });
    }
}

export async function deliverPaymentConfirmation(order: OrderEventOrder, origin: string, authority: string): Promise<void> {
    const deliveries: Promise<void>[] = [
        deliverOrderEvent(order.id, "payment.confirmed", "email", async () => {
            const email = String(order.billing?.email || "").trim();
            if (!email) return;
            await sendEmail(
                email,
                `Payment confirmed for order #${order.number}`,
                "Payment confirmed",
                `Your payment of ${Number(order.total).toFixed(2)} ${order.currency || ""} for order #${order.number} was confirmed. The order status is now ${order.status}.`,
                "payment-confirmation",
            );
        }),
        deliverOrderEvent(order.id, "payment.confirmed", "sms", async () => {
            await dispatchOrderSms({
                orderId: order.id,
                trigger: "status",
                oldStatus: "unpaid",
                newStatus: order.status,
                origin,
            });
        }),
    ];
    if (Number(order.customer_id || 0) > 0) {
        deliveries.push(deliverOrderEvent(order.id, "payment.confirmed", "notification", async () => {
            await emitNotification({
                userId: Number(order.customer_id),
                kind: "order.paid",
                level: "info",
                title: "Payment confirmed",
                body: "Your payment was verified and the order is now being processed.",
                url: "/account",
                dedupeKey: `payment:${order.id}:${authority}`,
            });
        }));
    }
    await Promise.allSettled(deliveries);
}
