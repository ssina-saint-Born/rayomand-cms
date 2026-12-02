"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/client";
import { Notice, Spinner } from "@/components/admin/ui";

export default function LearningCheckoutPage() {
  const params = useSearchParams();
  const [status, setStatus] = useState<"loading" | "ok" | "failed">("loading");
  const [detail, setDetail] = useState("");
  useEffect(() => {
    const orderId = params.get("order");
    const authority = params.get("authority") || params.get("Authority") || "";
    if (!orderId) { setStatus("failed"); setDetail("Missing order."); return; }
    void api<any>("/api/learning/checkout", { method: "POST", body: JSON.stringify({ action: "verify", orderId: Number(orderId), authority }) })
      .then((result) => {
        setStatus(result.ok ? "ok" : "failed");
        setDetail(result.ok ? "Payment verified and course enrollment activated." : "Payment was not verified.");
      })
      .catch((e) => { setStatus("failed"); setDetail(e instanceof Error ? e.message : "Verification failed."); });
  }, [params]);
  return (
    <main className="rm-public-page mx-auto max-w-2xl px-4 py-12">
      <h1 className="text-2xl font-semibold text-rm-dark">Checkout</h1>
      <div className="mt-6">
        {status === "loading" && <Spinner label="Verifying payment…" />}
        {status === "ok" && <><Notice type="success">{detail}</Notice><Link className="rm-btn primary mt-4" href="/learning/my">Go to my learning</Link></>}
        {status === "failed" && <><Notice type="error">{detail}</Notice><Link className="rm-btn mt-4" href="/learn">Back to courses</Link></>}
      </div>
    </main>
  );
}
