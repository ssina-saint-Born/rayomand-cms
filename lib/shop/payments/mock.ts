import { randomUUID } from "node:crypto";
import type { PaymentProvider, PaymentRequestInput } from "./types";

export class MockPaymentProvider implements PaymentProvider {
    id = "mock" as const;

    async request(input: PaymentRequestInput) {
        const authority = `mock_${randomUUID().replace(/-/g, "")}`;
        const origin = new URL(input.callbackUrl).origin;
        return { authority, redirectUrl: `${origin}/payments/mock?authority=${encodeURIComponent(authority)}` };
    }

    async verify() {
        return { ok: true, refId: `mock_${Date.now()}`, code: 100, message: "Local development payment." };
    }
}
