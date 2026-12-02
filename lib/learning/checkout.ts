import { randomBytes } from "node:crypto";
import { getDb, now, withTransaction } from "@/lib/db";
import { getCourse } from "./courses";
import { enrollUser } from "./progress";
import { getProvider } from "@/lib/shop/payments";
import { getShopSettings } from "@/lib/shop/core";
import { LearningValidationError, validateLearningId } from "./types";

export async function coursePrice(courseId: number): Promise<{ amount: number; currency: string; title: string }> {
  const course = await getCourse(validateLearningId(courseId, "Course"));
  if (!course || course.status !== "published") throw new LearningValidationError("Course not found.");
  const nowIso = now();
  const saleActive = Number(course.sale_price) > 0
    && (!course.sale_starts_at || course.sale_starts_at <= nowIso)
    && (!course.sale_ends_at || course.sale_ends_at >= nowIso);
  const settings = await getShopSettings().catch(() => ({ currency: "IRR" }));
  return {
    amount: Number(saleActive ? course.sale_price : course.price) || 0,
    currency: String((settings as any).currency || "IRR"),
    title: course.title,
  };
}

export async function startCourseCheckout(courseId: number, userId: number, callbackUrl: string): Promise<{ orderId: number; amount: number; redirectUrl?: string; authority?: string; free: boolean }> {
  const price = await coursePrice(courseId);
  if (price.amount <= 0) {
    await enrollUser(courseId, userId, { source: "free" });
    return { orderId: 0, amount: 0, free: true };
  }
  const number = String((await getDb().one("SELECT nextval('order_number_sequence') AS number")).number);
  const row = await getDb().one(
    `INSERT INTO orders (number,status,customer_id,billing,shipping,payment_method,payment_method_title,transaction_id,currency,discount_total,shipping_total,cart_tax,total,total_tax,customer_note,refunded_total,created_at,updated_at,access_token,shipping_method,shipping_method_title,shipping_tax,tax_lines)
     VALUES ($1,'on-hold',$2,'{}','{}','learning','Learning payment','',$3,0,0,0,$4,0,'',0,$5,$5,$6,'learning','Learning',0,'[]') RETURNING id`,
    number, userId, price.currency, price.amount, now(), randomBytes(32).toString("hex"),
  );
  const orderId = Number(row.id);
  await getDb().execute("INSERT INTO order_items (order_id,product_id,variation_id,name,quantity,subtotal,total,tax,sku) VALUES ($1,0,0,$2,1,$3,$3,0,$4)", orderId, `Course: ${price.title}`, price.amount, `course:${courseId}`);
  const provider = await getProvider();
  const payment = await provider.request({
    orderId,
    amount: price.amount,
    currency: price.currency,
    description: price.title,
    callbackUrl,
  });
  await getDb().execute("UPDATE orders SET transaction_id=$1,updated_at=$2 WHERE id=$3", payment.authority, now(), orderId);
  return { orderId, amount: price.amount, redirectUrl: payment.redirectUrl, authority: payment.authority, free: false };
}

export async function verifyCourseCheckout(orderId: number, authority: string, userId?: number): Promise<{ ok: boolean; enrollmentId?: number }> {
  const order = await getDb().one("SELECT * FROM orders WHERE id=$1", validateLearningId(orderId, "Order"));
  if (!order || String(order.payment_method) !== "learning") throw new LearningValidationError("Order not found.");
  if (userId && Number(order.customer_id) !== Number(userId)) throw new LearningValidationError("Forbidden.");
  if (["completed", "processing"].includes(String(order.status))) return { ok: true };
  const provider = await getProvider();
  const verified = await provider.verify({ authority, amount: Number(order.total) });
  if (!verified.ok) return { ok: false };
  const item = await getDb().one("SELECT sku FROM order_items WHERE order_id=$1 LIMIT 1", orderId);
  const match = /^course:(\d+)$/.exec(String(item?.sku || ""));
  if (!match) throw new LearningValidationError("Order is not a course purchase.");
  const courseId = Number(match[1]);
  return withTransaction(async () => {
    await getDb().execute("UPDATE orders SET status='completed',transaction_id=$1,paid_at=$2,updated_at=$2 WHERE id=$3", verified.refId || authority, now(), orderId);
    const enrollment = await enrollUser(courseId, Number(order.customer_id), { source: "purchase", orderId });
    return { ok: true, enrollmentId: Number(enrollment.id) };
  });
}
