import Link from "next/link";
import { getTranslator } from "@/lib/i18n-server";

export const dynamic = "force-dynamic";

export default function MockPaymentPage({ searchParams }: { searchParams: { authority?: string } }) {
    const tr = getTranslator();
    const authority = String(searchParams.authority || "").replace(/[^A-Za-z0-9_]/g, "");
    if (!authority) return <main className="mx-auto max-w-lg px-6 py-20 text-center"><h1 className="text-2xl font-extrabold">{tr("Invalid payment session.")}</h1></main>;
    return (<main className="mx-auto max-w-lg px-6 py-20">
      <div className="shop-card p-8 space-y-5 text-center">
        <h1 className="text-2xl font-extrabold">{tr("Local test payment")}</h1>
        <p className="text-sm text-shop-muted">{tr("This development-only gateway makes no real charge. Confirm to simulate a successful callback.")}</p>
        <div className="flex flex-col gap-3">
          <Link className="shop-btn shop-btn-primary w-full" href={`/api/storefront/payments/callback?Authority=${encodeURIComponent(authority)}&Status=OK`}>{tr("Confirm test payment")}</Link>
          <Link className="shop-btn shop-btn-secondary w-full" href={`/api/storefront/payments/callback?Authority=${encodeURIComponent(authority)}&Status=NOK`}>{tr("Cancel test payment")}</Link>
        </div>
      </div>
    </main>);
}
