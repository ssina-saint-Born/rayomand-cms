import { getShopSettings } from "../core";
import type { PaymentProvider, PaymentRequestInput, PaymentVerificationInput } from "./types";

async function config() {
    const settings = await getShopSettings();
    const merchantId = String(settings.payment_zarinpal_merchant_id || "").trim();
    if (!merchantId) throw new Error("Zarinpal merchant ID is not configured.");
    const sandbox = !!settings.payment_zarinpal_sandbox;
    const base = sandbox ? "https://sandbox.zarinpal.com" : "https://payment.zarinpal.com";
    return { merchantId, sandbox, api: `${base}/pg/v4/payment`, start: sandbox ? "https://sandbox.zarinpal.com/pg/StartPay" : "https://www.zarinpal.com/pg/StartPay" };
}

async function post(url: string, body: unknown) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Payment gateway returned HTTP ${response.status}.`);
    return json;
}

export class ZarinpalProvider implements PaymentProvider {
    id = "zarinpal" as const;

    async request(input: PaymentRequestInput) {
        if (String(input.currency || "IRR").toUpperCase() !== "IRR")
            throw new Error("Zarinpal payments require IRR currency.");
        const amount = Number(input.amount);
        if (!Number.isInteger(amount)) throw new Error("Zarinpal payments require a whole-number IRR amount.");
        const { merchantId, api, start } = await config();
        const json = await post(`${api}/request.json`, {
            merchant_id: merchantId,
            amount,
            callback_url: input.callbackUrl,
            description: input.description.slice(0, 255),
            metadata: { mobile: input.mobile || undefined, email: input.email || undefined, order_id: input.orderId },
        });
        const data = json?.data || {};
        if (Number(data.code) !== 100 || !data.authority) {
            const message = String(data.message || json?.errors?.message || "Payment request was rejected.");
            throw new Error(message);
        }
        return { authority: String(data.authority), redirectUrl: `${start}/${encodeURIComponent(data.authority)}` };
    }

    async verify(input: PaymentVerificationInput): Promise<{ ok: boolean; refId?: string; code?: number; message?: string }> {
        const amount = Number(input.amount);
        if (!Number.isInteger(amount)) return { ok: false, code: 0, message: "Zarinpal payments require a whole-number IRR amount." };
        const { merchantId, api } = await config();
        const json = await post(`${api}/verify.json`, {
            merchant_id: merchantId,
            authority: input.authority,
            amount,
        });
        const data = json?.data || {};
        const code = Number(data.code || 0);
        return {
            ok: code === 100 || code === 101,
            refId: data.ref_id ? String(data.ref_id) : undefined,
            code,
            message: String(data.message || json?.errors?.message || ""),
        };
    }
}
