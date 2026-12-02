"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/components/LanguageProvider";
import { api } from "@/lib/client";

export default function ContentPasswordGate({ postId }: { postId: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/content/password/unlock", {
        method: "POST",
        body: JSON.stringify({ id: postId, password }),
      });
      setPassword("");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Incorrect password."));
    } finally {
      setBusy(false);
    }
  }

  return (<section className="rm-theme-card mx-auto max-w-md space-y-4 p-6" aria-labelledby="content-password-heading">
    <h1 id="content-password-heading" className="text-xl font-semibold">{t("Protected content")}</h1>
    <p className="text-sm text-rm-muted">{t("Enter the password to read this content.")}</p>
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm">
        {t("Content password")}
        <input className="rm-input mt-1" type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={(event) => setPassword(event.target.value)} />
      </label>
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      <button className="rm-btn rm-btn-primary" type="submit" disabled={busy}>{busy ? t("Unlocking…") : t("Unlock content")}</button>
    </form>
  </section>);
}
