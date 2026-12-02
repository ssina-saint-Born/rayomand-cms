import { ok, fail, auth } from "@/lib/api";
import { getShopSettings } from "@/lib/shop/core";
import { getProvider } from "@/lib/shop/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
    const { res } = await auth("editor");
    if (res) return res;
    const settings = await getShopSettings();
    const base = String(settings.payment_zarinpal_callback_base || "").trim().replace(/\/+$/, "") || "http://localhost:3131";
    try {
        const provider = await getProvider("zarinpal");
        const result = await provider.request({
            orderId: 0,
            amount: 1000,
            currency: String(settings.currency || "IRR"),
            description: "Rayomand CMS gateway connection test",
            callbackUrl: `${base}/api/storefront/payments/callback`,
        });
        return ok({ connected: true, authority: result.authority, sandbox: !!settings.payment_zarinpal_sandbox });
    } catch (error: any) {
        return fail(error.message || "Gateway connection failed.", 502);
    }
}
