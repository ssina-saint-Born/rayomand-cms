"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";

// Raw fetch helper: the shared api() helper collapses non-2xx bodies into a
// bare Error, while SMS 2FA needs the 429 retry_after_seconds and the exact
// 403/502 messages from the body. All calls target /api/security/2fa, which
// uses the plain ok()/fail() envelope.
const BASE_PATH: string = process.env.NEXT_PUBLIC_CMS_BASE_PATH ?? "";

async function req2fa(method: string, body?: Record<string, unknown>): Promise<{ status: number; data: any }> {
    const headers: Record<string, string> = {};
    if (body !== undefined)
        headers["Content-Type"] = "application/json";
    if (method !== "GET" && method !== "HEAD") {
        try {
            const t = await fetch(`${BASE_PATH}/api/csrf`).then((r) => r.json());
            headers["x-csrf-token"] = String(t?.token || "");
        }
        catch { /* never block a request on CSRF priming */ }
    }
    const res = await fetch(`${BASE_PATH}/api/security/2fa`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

interface TwoFactorStatus {
    enabled: boolean;
    method: string;
    hasPasskeys?: boolean;
    recoveryCodesLeft: number;
    enrolledAt: string | null;
    maskedPhone?: string;
    hasPassword?: boolean;
}

export default function TwoFactorCard({ variant = "admin", userRole, hasPassword, defaultPhone }: {
    variant?: "admin" | "shop";
    userRole?: string;
    hasPassword?: boolean;
    defaultPhone?: string;
}) {
    const { t: tr } = useI18n();
    const [status, setStatus] = useState<TwoFactorStatus | null>(null);
    const [serverHasPassword, setServerHasPassword] = useState<boolean | null>(null);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    // TOTP enroll flow
    const [totpSecret, setTotpSecret] = useState<{ secret: string; uri: string } | null>(null);
    const [totpCode, setTotpCode] = useState("");
    // SMS enroll flow
    const [smsPhone, setSmsPhone] = useState(defaultPhone ?? "");
    const [smsChallenge, setSmsChallenge] = useState<{ challenge_token: string; masked_phone: string } | null>(null);
    const [smsCode, setSmsCode] = useState("");
    // Recovery codes are shown exactly once, right after enabling.
    const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
    // Disable flow
    const [disablePassword, setDisablePassword] = useState("");

    // TOTP enrollment stays gated to roles that must carry a second factor;
    // SMS enrollment is an opt-in any signed-in user (staff or customer) may
    // take, mirroring the server rules in /api/security/2fa.
    const totpEligible = ["administrator", "editor", "admin", "owner"].includes(String(userRole ?? ""));
    // The authoritative password-presence flag comes from the GET response;
    // the optional prop only avoids a flicker before the first load.
    const effectiveHasPassword = serverHasPassword ?? hasPassword;
    const passwordRequired = effectiveHasPassword === true;

    async function load() {
        setLoadError("");
        try {
            const { status: s, data } = await req2fa("GET");
            if (s >= 200 && s < 300) {
                setStatus(data as TwoFactorStatus);
                if (typeof data?.hasPassword === "boolean")
                    setServerHasPassword(data.hasPassword);
            }
            else
                setLoadError(String(data?.message_key || data?.error || ""));
        }
        catch {
            setLoadError(tr("Could not load the two-factor status."));
        }
    }
    useEffect(() => { load(); }, []);

    function fail(data: any, status: number): string {
        const base = String(data?.message_key || data?.error || "");
        if (status === 429 && data?.retry_after_seconds)
            return tr("Too many requests. Try again in {s} seconds.", { s: Number(data.retry_after_seconds) });
        return base;
    }

    async function run(fn: () => Promise<void>) {
        setBusy(true);
        setError("");
        await fn();
        setBusy(false);
    }

    async function enrollTotp() {
        await run(async () => {
            const { status: s, data } = await req2fa("POST", { action: "enroll", method: "totp" });
            if (s >= 200 && s < 300 && data?.secret) {
                setTotpSecret({ secret: String(data.secret), uri: String(data.uri || "") });
                setTotpCode("");
            }
            else setError(tr(fail(data, s)));
        });
    }

    async function enableTotp() {
        await run(async () => {
            const { status: s, data } = await req2fa("PUT", { code: totpCode.trim(), method: "totp" });
            if (s >= 200 && s < 300) {
                setTotpSecret(null);
                setTotpCode("");
                if (Array.isArray(data?.recovery_codes))
                    setRecoveryCodes(data.recovery_codes.map(String));
                await load();
            }
            else setError(tr(fail(data, s)));
        });
    }

    async function enrollSms() {
        await run(async () => {
            const { status: s, data } = await req2fa("POST", { action: "enroll", method: "sms", ...(smsPhone.trim() ? { phone: smsPhone.trim() } : {}) });
            if (s >= 200 && s < 300 && data?.challenge_token) {
                setSmsChallenge({ challenge_token: String(data.challenge_token), masked_phone: String(data.masked_phone || "") });
                setSmsCode("");
            }
            else setError(tr(fail(data, s)));
        });
    }

    async function enableSms() {
        await run(async () => {
            const { status: s, data } = await req2fa("PUT", { code: smsCode.trim(), method: "sms", challenge_token: smsChallenge?.challenge_token || "" });
            if (s >= 200 && s < 300) {
                setSmsChallenge(null);
                setSmsCode("");
                if (Array.isArray(data?.recovery_codes))
                    setRecoveryCodes(data.recovery_codes.map(String));
                await load();
            }
            else setError(tr(fail(data, s)));
        });
    }

    async function disable() {
        await run(async () => {
            const { status: s, data } = await req2fa("POST", { action: "disable", ...(disablePassword ? { password: disablePassword } : {}) });
            if (s >= 200 && s < 300) {
                setDisablePassword("");
                await load();
            }
            else setError(tr(fail(data, s)));
        });
    }

    const inputCls = variant === "shop" ? "shop-input mt-1 w-full" : "rm-input mt-1 w-full";
    const btnPrimary = variant === "shop" ? "shop-btn shop-btn-primary" : "rm-btn rm-btn-primary";
    const btnSecondary = variant === "shop" ? "shop-btn" : "rm-btn rm-btn-secondary";

    if (loadError)
        return <p className={`text-sm font-semibold ${variant === "shop" ? "text-shop-red" : "text-rm-red"}`}>{tr(loadError)}</p>;
    if (!status)
        return <p className={`text-sm ${variant === "shop" ? "text-shop-muted" : "text-rm-muted"}`}>{tr("Loading…")}</p>;

    return (<div className={variant === "shop" ? "shop-card p-5 space-y-4" : "rm-admin-card p-5 space-y-4"}>
      <div>
        <h2 className={`font-bold ${variant === "shop" ? "" : "text-sm text-rm-dark"}`}>{tr("Two-factor authentication")}</h2>
        <p className={`text-xs mt-1 ${variant === "shop" ? "text-shop-muted" : "text-rm-muted"}`}>
          {status.enabled
            ? <>
                {tr("Active:")}{" "}<strong>{status.method === "sms" ? tr("SMS code") : tr("Authenticator app")}</strong>
                {status.maskedPhone ? <> · <span dir="ltr">{status.maskedPhone}</span></> : null}
                {status.enrolledAt ? <> · {tr("Enrolled:")} {new Date(status.enrolledAt).toLocaleDateString()}</> : null}
                {" · "}{tr("{n} recovery codes left", { n: status.recoveryCodesLeft })}
              </>
            : tr("No second factor is enabled on this account.")}
        </p>
      </div>

      {error && <p className={`text-sm font-semibold ${variant === "shop" ? "text-shop-red" : "text-rm-red"}`} role="alert">{error}</p>}

      {recoveryCodes && (
        <div className="rounded border border-yellow-400 bg-yellow-50 p-3">
          <p className="text-sm font-semibold text-rm-yellow">{tr("Save your recovery codes now — they are shown only once.")}</p>
          <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-xs" dir="ltr">
            {recoveryCodes.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <button type="button" className="text-xs underline mt-2" onClick={() => setRecoveryCodes(null)}>{tr("I have saved them")}</button>
        </div>
      )}

      {status.enabled ? (<>
        <p className={`text-xs ${variant === "shop" ? "text-shop-muted" : "text-rm-muted"}`}>
          {tr("To switch to another method, disable the current second factor first. Enrollment never replaces an active factor silently.")}
        </p>
        <div className="space-y-2 border-t border-rm-border/40 pt-3">
          <p className="text-sm font-semibold">{tr("Disable the second factor")}</p>
          <label className="block text-sm">
            <span className={variant === "shop" ? "text-shop-muted" : "text-rm-muted"}>{tr("Current password")}</span>
            <input className={inputCls} type="password" autoComplete="current-password" value={disablePassword} onChange={(e) => setDisablePassword(e.target.value)}/>
            <span className={`block text-xs mt-1 ${variant === "shop" ? "text-shop-muted" : "text-rm-muted"}`}>
              {effectiveHasPassword === false
                ? tr("This account has no password, so the signed-in session is the proof.")
                : tr("Required for accounts that have a password; passwordless accounts may leave it blank.")}
            </span>
          </label>
          <button type="button" className={btnSecondary} disabled={busy || (passwordRequired && !disablePassword)} onClick={disable}>{busy ? tr("Please wait…") : tr("Disable second factor")}</button>
        </div>
      </>) : (<>
        {totpEligible && (
          <div className="space-y-2 border-t border-rm-border/40 pt-3">
            <p className="text-sm font-semibold">{tr("Authenticator app (TOTP)")}</p>
            {!totpSecret ? (
              <button type="button" className={btnSecondary} disabled={busy} onClick={enrollTotp}>{busy ? tr("Please wait…") : tr("Start TOTP enrollment")}</button>
            ) : (<>
              <p className="text-xs text-rm-muted">{tr("Add this secret to your authenticator app, then enter the current 6-digit code.")}</p>
              <p className="font-mono text-xs break-all rounded bg-rm-gray p-2" dir="ltr">{totpSecret.secret}</p>
              {totpSecret.uri && <p className="font-mono text-[10px] break-all text-rm-muted" dir="ltr">{totpSecret.uri}</p>}
              <div className="flex gap-2 items-end flex-wrap">
                <label className="block text-sm flex-1 min-w-[8rem]">
                  <span className="text-rm-muted">{tr("Authenticator code")}</span>
                  <input className={inputCls} dir="ltr" inputMode="numeric" maxLength={6} value={totpCode} onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}/>
                </label>
                <button type="button" className={btnPrimary} disabled={busy || totpCode.length < 6} onClick={enableTotp}>{tr("Enable")}</button>
                <button type="button" className={btnSecondary} disabled={busy} onClick={() => { setTotpSecret(null); setTotpCode(""); }}>{tr("Cancel")}</button>
              </div>
            </>)}
          </div>
        )}
        <div className="space-y-2 border-t border-rm-border/40 pt-3">
          <p className="text-sm font-semibold">{tr("SMS code")}</p>
          {!smsChallenge ? (<>
            <label className="block text-sm">
              <span className={variant === "shop" ? "text-shop-muted" : "text-rm-muted"}>{tr("Mobile number")}</span>
              <input className={inputCls} dir="ltr" inputMode="tel" placeholder="0912…" value={smsPhone} onChange={(e) => setSmsPhone(e.target.value)}/>
              <span className={`block text-xs mt-1 ${variant === "shop" ? "text-shop-muted" : "text-rm-muted"}`}>{tr("Defaults to the mobile number on your account when left as is.")}</span>
            </label>
            <button type="button" className={btnSecondary} disabled={busy} onClick={enrollSms}>{busy ? tr("Please wait…") : tr("Send enrollment code")}</button>
          </>) : (<>
            <p className="text-sm" dir="ltr">{tr("Code sent to {phone}", { phone: smsChallenge.masked_phone })}</p>
            <div className="flex gap-2 items-end flex-wrap">
              <label className="block text-sm flex-1 min-w-[8rem]">
                <span className={variant === "shop" ? "text-shop-muted" : "text-rm-muted"}>{tr("Verification code")}</span>
                <input className={inputCls} dir="ltr" inputMode="numeric" maxLength={8} value={smsCode} onChange={(e) => setSmsCode(e.target.value.replace(/[^\d]/g, ""))}/>
              </label>
              <button type="button" className={btnPrimary} disabled={busy || smsCode.length < 6} onClick={enableSms}>{tr("Enable")}</button>
              <button type="button" className={btnSecondary} disabled={busy} onClick={() => { setSmsChallenge(null); setSmsCode(""); }}>{tr("Cancel")}</button>
            </div>
          </>)}
        </div>
      </>)}
    </div>);
}