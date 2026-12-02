export interface PaymentRequestInput {
    orderId: number;
    amount: number;
    currency: string;
    description: string;
    callbackUrl: string;
    mobile?: string;
    email?: string;
}

export interface PaymentVerificationInput {
    authority: string;
    amount: number;
}

export interface PaymentProvider {
    id: "zarinpal" | "mock";
    request(input: PaymentRequestInput): Promise<{ authority: string; redirectUrl: string }>;
    verify(input: PaymentVerificationInput): Promise<{ ok: boolean; refId?: string; code?: number; message?: string }>;
}
