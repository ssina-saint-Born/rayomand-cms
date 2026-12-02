import { getDb, now, withTransaction } from "@/lib/db";
import { getOrder } from "@/lib/shop/orders";
import { adjustStock, bumpSales } from "@/lib/shop/products";
import { getProvider } from "@/lib/shop/payments";
import { deliverPaymentConfirmation } from "@/lib/shop/order-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAID = new Set(["processing", "completed"]);
const CLOSED = new Set(["processing", "completed", "refunded"]);

function receipt(order: any, result: "ok" | "failed" | "cancelled" | "verifying", origin: string) {
    const params = new URLSearchParams({ key: order.access_token, payment: result });
    return Response.redirect(new URL(`/purchase/receipt/${order.id}?${params.toString()}`, origin));
}

export async function GET(req: Request) {
    const url = new URL(req.url);
    const authority = String(url.searchParams.get("Authority") || url.searchParams.get("authority") || "").trim();
    const status = String(url.searchParams.get("Status") || url.searchParams.get("status") || "").toUpperCase();
    if (!authority) return Response.redirect(new URL("/collection?payment=not-found", url.origin));

    const db = getDb();
    const attempt = await db.one("SELECT * FROM payment_attempts WHERE authority=$1 ORDER BY id DESC LIMIT 1", authority);
    if (!attempt) return Response.redirect(new URL("/collection?payment=not-found", url.origin));
    const order = await getOrder(Number(attempt.order_id));
    if (!order) return Response.redirect(new URL("/collection?payment=not-found", url.origin));
    const sanitized = JSON.stringify({ authority, status: status === "OK" ? "OK" : "NOK" });

    if (status !== "OK") {
        const current = await db.one("SELECT status FROM payment_attempts WHERE id=$1", Number(attempt.id));
        if (current?.status === "paid") {
            await deliverPaymentConfirmation(order, url.origin, authority);
            return receipt(order, "ok", url.origin);
        }
        if (current?.status !== "verifying")
            await db.execute("UPDATE payment_attempts SET status='failed',callback_payload=$1,error=$2 WHERE id=$3 AND status NOT IN ('paid','verifying')", sanitized, "Gateway cancelled the payment.", Number(attempt.id));
        return receipt(order, "cancelled", url.origin);
    }

    const claim = await withTransaction(async () => {
        const transaction = getDb();
        const lockedAttempt = await transaction.one("SELECT * FROM payment_attempts WHERE id=$1 AND authority=$2 FOR UPDATE", Number(attempt.id), authority);
        if (!lockedAttempt) return { error: "not-found" };
        if (lockedAttempt.status === "paid") return { paid: true };
        if (lockedAttempt.status === "verifying") return { verifying: true };
        if (!["pending", "requesting"].includes(lockedAttempt.status)) return { failed: true };
        const lockedOrder = await transaction.one("SELECT * FROM orders WHERE id=$1 FOR UPDATE", Number(lockedAttempt.order_id));
        if (!lockedOrder) return { error: "not-found" };
        if (CLOSED.has(lockedOrder.status)) return { closed: true };
        await transaction.execute("UPDATE payment_attempts SET status='verifying',callback_payload=$1,error='' WHERE id=$2", sanitized, Number(lockedAttempt.id));
        return { attemptId: Number(lockedAttempt.id), orderId: Number(lockedOrder.id), provider: String(lockedAttempt.provider), amount: Number(lockedAttempt.amount) };
    });
    if (claim.error) return Response.redirect(new URL("/collection?payment=not-found", url.origin));
    if (claim.paid) {
        await deliverPaymentConfirmation(order, url.origin, authority);
        return receipt(order, "ok", url.origin);
    }
    if (claim.verifying) return receipt(order, "verifying", url.origin);
    if (claim.failed) return receipt(order, "failed", url.origin);
    if (claim.closed) {
        await db.execute("UPDATE payment_attempts SET status='failed',error=$1 WHERE id=$2 AND status IN ('pending','requesting')", "Order is already paid or closed.", Number(attempt.id));
        return receipt(order, "failed", url.origin);
    }

    try {
        const provider = await getProvider(claim.provider);
        const verified = await provider.verify({ authority, amount: claim.amount! });
        const mismatch = Math.abs(claim.amount! - Number(order.total)) > 0.001;
        if (!verified.ok || mismatch) {
            const message = mismatch ? "Payment amount mismatch." : (verified.message || "Payment verification failed.");
            await withTransaction(async () => {
                await getDb().execute(
                    "UPDATE payment_attempts SET status='failed',error=$1,callback_payload=$2 WHERE id=$3 AND status='verifying'",
                    String(message).slice(0, 500), JSON.stringify({ authority, status, code: verified.code, message: verified.message, ref_id: verified.refId }), claim.attemptId!,
                );
            });
            return receipt(order, "failed", url.origin);
        }

        const finalized = await withTransaction(async () => {
            const transaction = getDb();
            const lockedAttempt = await transaction.one("SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE", claim.attemptId!);
            const lockedOrder = await transaction.one("SELECT * FROM orders WHERE id=$1 FOR UPDATE", claim.orderId!);
            if (!lockedAttempt || !lockedOrder || lockedAttempt.status !== "verifying") return { already: true };
            if (CLOSED.has(lockedOrder.status)) return { closed: true };
            if (Math.abs(Number(lockedAttempt.amount) - Number(lockedOrder.total)) > 0.001) throw new Error("Payment amount mismatch.");
            const wasPaid = PAID.has(lockedOrder.status);
            const timestamp = now();
            await transaction.execute(
                "UPDATE payment_attempts SET status='paid',ref_id=$1,callback_payload=$2,verified_at=$3,error='' WHERE id=$4",
                verified.refId || "", JSON.stringify({ authority, status, code: verified.code, message: verified.message, ref_id: verified.refId }), timestamp, Number(lockedAttempt.id),
            );
            const nextStatus = lockedOrder.status === "refunded" ? "refunded" : wasPaid ? lockedOrder.status : "processing";
            await transaction.execute(
                "UPDATE orders SET transaction_id=$1,paid_at=$2,updated_at=$2,status=$3,coupon_usage_state=CASE WHEN coupon_usage_state='reserved' THEN 'consumed' ELSE coupon_usage_state END WHERE id=$4",
                verified.refId || authority, timestamp, nextStatus, Number(lockedOrder.id),
            );
            if (!wasPaid) {
                await transaction.execute(
                    `INSERT INTO order_event_deliveries
                        (order_id,event,channel,status,attempts,claimed_at,completed_at,error,created_at)
                     VALUES ($1,'payment.confirmed','email','pending',0,NULL,NULL,'',$2),
                            ($1,'payment.confirmed','sms','pending',0,NULL,NULL,'',$2)
                     ON CONFLICT (order_id,event,channel) DO NOTHING`,
                    Number(lockedOrder.id), timestamp,
                );
                if (Number(lockedOrder.customer_id || 0) > 0) {
                    await transaction.execute(
                        `INSERT INTO order_event_deliveries
                            (order_id,event,channel,status,attempts,claimed_at,completed_at,error,created_at)
                         VALUES ($1,'payment.confirmed','notification','pending',0,NULL,NULL,'',$2)
                         ON CONFLICT (order_id,event,channel) DO NOTHING`,
                        Number(lockedOrder.id), timestamp,
                    );
                }
            }
            if (!wasPaid) {
                for (const item of (await transaction.many("SELECT * FROM order_items WHERE order_id=$1", Number(lockedOrder.id)))) {
                    await adjustStock(item.variation_id || item.product_id, -Number(item.quantity));
                    await bumpSales(item.product_id, Number(item.quantity));
                }
            }
            await transaction.execute(
                "INSERT INTO order_notes (order_id,author,content,is_customer_note,created_at) VALUES ($1,$2,$3,0,$4) RETURNING id",
                Number(lockedOrder.id), "payment", "Payment verified by the payment provider.", timestamp,
            );
            return { confirmed: true };
        });
        if (finalized.closed) {
            await getDb().execute("UPDATE payment_attempts SET status='failed',error=$1 WHERE id=$2 AND status='verifying'", "Order is already paid or closed.", claim.attemptId!);
            return receipt(order, "failed", url.origin);
        }
        const paidOrder = await getOrder(claim.orderId!);
        await deliverPaymentConfirmation(paidOrder, url.origin, authority);
        return receipt(paidOrder, "ok", url.origin);
    } catch (error: any) {
        await getDb().execute(
            "UPDATE payment_attempts SET status='pending',error=$1,callback_payload=$2 WHERE id=$3 AND status='verifying'",
            String(error.message || "Payment verification failed.").slice(0, 500), sanitized, claim.attemptId!,
        );
        return receipt(order, "failed", url.origin);
    }
}
