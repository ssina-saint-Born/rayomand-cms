import { timingSafeEqual, randomUUID } from "node:crypto";
import { ok, fail, readBody } from "@/lib/api";
import { currentUser } from "@/lib/auth";
import { getDb, now, withTransaction } from "@/lib/db";
import { getOrder } from "@/lib/shop/orders";
import { getShopSettings } from "@/lib/shop/core";
import { getProvider } from "@/lib/shop/payments";
import { resolveOrigin } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
    const user = await currentUser();
    const body = await readBody(req);
    const orderId = Number(body.order_id || 0);
    if (!orderId) return fail("Order id is required.", 400);
    const suppliedKey = req.headers.get("Idempotency-Key")?.trim();
    if (suppliedKey && !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) return fail("Invalid idempotency key.", 400);
    const idempotencyKey = suppliedKey || randomUUID();

    const order = await getOrder(orderId);
    if (!order) return fail("Order not found.", 404);
    const token = String(body.access_token || "").trim();
    const owns = !!user && order.customer_id === user.id;
    const expected = Buffer.from(order.access_token || "");
    const provided = Buffer.from(token);
    const validToken = expected.length > 0 && provided.length === expected.length && timingSafeEqual(expected, provided);
    if (!owns && !validToken) return fail("You do not have access to this order.", 403);
    if (order.total <= 0) return fail("This order does not require payment.", 422);
    if (["processing", "completed", "refunded"].includes(order.status)) return fail("This order is already paid or closed.", 409);
    if (!["zarinpal", "mock"].includes(order.payment_method)) return fail("This order uses a manual payment method.", 422);

    const settings = await getShopSettings();
    let callbackBase = String(settings.payment_zarinpal_callback_base || "").trim().replace(/\/+$/, "");
    if (!callbackBase) callbackBase = await resolveOrigin();
    try { new URL(callbackBase); } catch { return fail("Payment callback URL is not configured correctly.", 500); }
    const callbackUrl = `${callbackBase}/api/storefront/payments/callback`;
    const provider = await getProvider(order.payment_method);
    const description = `Order #${order.number}`;
    const requestPayload = { order_id: orderId, amount: order.total, currency: settings.currency, description };

    const claim = await withTransaction(async () => {
        const db = getDb();
        const locked = await db.one("SELECT * FROM orders WHERE id=$1 FOR UPDATE", orderId);
        if (!locked) return { error: "Order not found.", status: 404 };
        if (Number(locked.total) <= 0) return { error: "This order does not require payment.", status: 422 };
        if (["processing", "completed", "refunded"].includes(locked.status)) return { error: "This order is already paid or closed.", status: 409 };
        if (!["zarinpal", "mock"].includes(locked.payment_method)) return { error: "This order uses a manual payment method.", status: 422 };
        if (locked.payment_method === "zarinpal" && !Number.isInteger(Number(locked.total)))
            return { error: "Zarinpal payments require a whole-number IRR amount.", status: 422 };
        const existing = await db.one("SELECT * FROM payment_attempts WHERE order_id=$1 AND idempotency_key=$2 FOR UPDATE", orderId, idempotencyKey);
        if (existing) {
            if (existing.status === "failed") return { error: existing.error || "Payment request failed.", status: 502 };
            if (existing.status === "pending" && existing.authority && existing.redirect_url)
                return { replay: { redirectUrl: existing.redirect_url, attemptId: Number(existing.id), provider: existing.provider } };
            return { error: "This payment request is already being processed.", status: 409 };
        }
        const attempts = Number((await db.one("SELECT COUNT(*) c FROM payment_attempts WHERE order_id=$1 AND created_at>$2", orderId, new Date(Date.now() - 15 * 60_000).toISOString())).c);
        if (attempts >= 5) return { error: "Too many payment attempts. Please try again later.", status: 429 };
        const attempt = await db.execute(
            `INSERT INTO payment_attempts
                (order_id,provider,authority,amount,status,request_payload,created_at,idempotency_key)
             VALUES ($1,$2,'',$3,'requesting',$4,$5,$6) RETURNING id`,
            orderId, provider.id, Number(locked.total), JSON.stringify(requestPayload), now(), idempotencyKey,
        );
        return { attemptId: Number(attempt.id), amount: Number(locked.total), paymentMethod: String(locked.payment_method) };
    });
    if (claim.error) return fail(claim.error, claim.status);
    if (claim.replay) return ok(claim.replay);

    try {
        const result = await provider.request({
            orderId,
            amount: claim.amount!,
            currency: String(settings.currency || "IRR"),
            description,
            callbackUrl,
            mobile: order.billing?.phone,
            email: order.billing?.email || order.customer?.email || undefined,
        });
        const updated = await getDb().execute(
            "UPDATE payment_attempts SET authority=$1,redirect_url=$2,status='pending',error='' WHERE id=$3 AND status='requesting'",
            result.authority, result.redirectUrl, claim.attemptId!,
        );
        if (!updated.changes) return fail("This payment request is already being processed.", 409);
        return ok({ redirectUrl: result.redirectUrl, attemptId: claim.attemptId!, provider: provider.id });
    } catch (error: any) {
        await getDb().execute(
            "UPDATE payment_attempts SET status='failed',error=$1 WHERE id=$2 AND status='requesting'",
            String(error.message || "Payment request failed.").slice(0, 500), claim.attemptId!,
        );
        return fail(error.message || "Payment request failed.", 502);
    }
}
