import { getShopSettings } from "../core";
import { MockPaymentProvider } from "./mock";
import { ZarinpalProvider } from "./zarinpal";
import type { PaymentProvider } from "./types";

export async function getProvider(id?: string): Promise<PaymentProvider> {
    const settings = await getShopSettings();
    if (id === "mock") {
        if (process.env.NODE_ENV === "production" || !settings.payment_mock_enabled) {
            throw new Error("Local test payments are unavailable.");
        }
        return new MockPaymentProvider();
    }
    if (id && id !== "zarinpal") throw new Error("Unsupported payment provider.");
    if (!settings.payment_zarinpal_enabled) throw new Error("Online payment is not enabled.");
    return new ZarinpalProvider();
}

export function availableProviders(settings: Record<string, any>): string[] {
    const result: string[] = [];
    if (settings.payment_zarinpal_enabled && settings.payment_zarinpal_merchant_id) result.push("zarinpal");
    if (process.env.NODE_ENV !== "production" && settings.payment_mock_enabled) result.push("mock");
    return result;
}
