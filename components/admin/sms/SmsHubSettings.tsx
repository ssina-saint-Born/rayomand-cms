"use client";
import { useI18n } from "@/components/LanguageProvider";

import type { HubPurpose, SmsHubConfig } from "@/lib/sms/hub-config";
import React, { useEffect, useState } from "react";
import { Notice, Spinner } from "@/components/admin/ui";

// Raw fetch helper: the shared api() collapses non-2xx bodies into a bare
// Error, while the Hub envelope carries both a stable code and the concrete
// validation detail in `error`.
const BASE_PATH: string = process.env.NEXT_PUBLIC_CMS_BASE_PATH ?? "";

interface HubErrorPayload {
    code?: string;
    message_key?: string;
    error?: string;
    retry_after_seconds?: number;
}

interface HubFetchResult<T = any> {
    ok: boolean;
    status: number;
    data: T | null;
    error: HubErrorPayload | null;
}

async function hubFetch<T = any>(path: string, init?: { method?: string; body?: string }): Promise<HubFetchResult<T>> {
    const method = (init?.method || "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.body !== undefined)
        headers["Content-Type"] = "application/json";
    if (method !== "GET" && method !== "HEAD") {
        try {
            const t = await fetch(`${BASE_PATH}/api/csrf`).then((r) => r.json());
            headers["x-csrf-token"] = String(t?.token || "");
        }
        catch { /* never block a request on CSRF priming */ }
    }
    const res = await fetch(`${BASE_PATH}${path}`, {
        method,
        headers,
        ...(init?.body !== undefined ? { body: init.body } : {}),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
        const err = data && typeof data === "object" ? (data as HubErrorPayload) : null;
        return { ok: false, status: res.status, data: null, error: err };
    }
    return { ok: true, status: res.status, data: data as T, error: null };
}

// The six hub purposes, in the exact order of HUB_PURPOSES. two_factor is
// invoked internally by the login flows, never through the public otp/send.
const PURPOSES: { id: HubPurpose; label: string; hint?: string }[] = [
    { id: "signup", label: "Sign-up" },
    { id: "login", label: "Login" },
    { id: "password_reset", label: "Password reset" },
    { id: "phone_verify", label: "Phone verify" },
    { id: "two_factor", label: "Two-factor", hint: "Invoked internally by the login second-factor flows; it is never exposed through the public otp/send endpoint." },
    { id: "notification", label: "Notification" },
];

// Placeholders allowed inside a hub template (lib/sms/hub-config.ts).
const TEMPLATE_CHIPS = ["{code}", "{app_name}", "{ttl_minutes}", "{title}", "{message}"];

interface SubsystemHooks {
    lms: boolean;
    tickets: boolean;
    assembly: boolean;
    lmsRequireExplicitOptIn: boolean;
}

export default function SmsHubSettings() {
    const { t: tr } = useI18n();
    const [draft, setDraft] = useState<SmsHubConfig | null>(null);
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [busy, setBusy] = useState(false);
    const [hooks, setHooks] = useState<SubsystemHooks | null>(null);
    const [hooksBusy, setHooksBusy] = useState(false);
    const [hooksError, setHooksError] = useState("");
    const [hooksMsg, setHooksMsg] = useState("");

    function hubErrorMessage(error: HubErrorPayload | null, status: number): string {
        if (!error)
            return `${tr("Request failed.")} (${status})`;
        const code = String(error.code || error.message_key || "");
        const detail = String(error.error || "");
        const codeLabel = code ? tr(code) : "";
        if (codeLabel && codeLabel !== code && detail && detail !== codeLabel && detail !== code)
            return `${codeLabel}: ${tr(detail)}`;
        if (detail)
            return tr(detail);
        if (codeLabel)
            return codeLabel;
        return tr("Request failed.");
    }

    useEffect(() => {
        (async () => {
            // Hub envelope: { ok, protocol_version, code, data: { config } }.
            const res = await hubFetch<{ data: { config: SmsHubConfig } }>("/api/sms/hub/config");
            if (res.ok && res.data?.data?.config)
                setDraft(res.data.data.config);
            else
                setError(hubErrorMessage(res.error, res.status));
        })();
    }, []);

    useEffect(() => {
        (async () => {
            // Hub envelope: { ok, protocol_version, code, data: { hooks } }.
            const res = await hubFetch<{ data: { hooks: SubsystemHooks } }>("/api/sms/hub/hooks");
            if (res.ok && res.data?.data?.hooks)
                setHooks(res.data.data.hooks);
            else
                setHooksError(hubErrorMessage(res.error, res.status));
        })();
    }, []);

    if (error)
        return (<div className="max-w-4xl space-y-4">
            <h1 className="text-[23px] text-rm-dark">{tr("SMS Hub")}</h1>
            <Notice type="error">{tr(error)}</Notice>
        </div>);
    if (!draft)
        return <Spinner label={tr("Loading SMS hub settings…")}/>;

    const set = <K extends keyof SmsHubConfig>(key: K, value: SmsHubConfig[K]) => setDraft((d) => d ? { ...d, [key]: value } : d);
    const setOtp = (key: keyof SmsHubConfig["otp"], value: number) => setDraft((d) => d ? { ...d, otp: { ...d.otp, [key]: value } } : d);
    const setPurpose = (purpose: HubPurpose, patch: Partial<SmsHubConfig["purposes"][HubPurpose]>) =>
        setDraft((d) => d ? { ...d, purposes: { ...d.purposes, [purpose]: { ...d.purposes[purpose], ...patch } } } : d);

    async function save() {
        setBusy(true);
        setError("");
        setMsg("");
        // PUT expects the raw SmsHubConfig and answers data.config.
        const res = await hubFetch<{ data: { config: SmsHubConfig } }>("/api/sms/hub/config", { method: "PUT", body: JSON.stringify(draft) });
        if (res.ok && res.data?.data?.config) {
            setDraft(res.data.data.config);
            setMsg(tr("Settings saved."));
        }
        else {
            setError(hubErrorMessage(res.error, res.status));
        }
        setBusy(false);
    }

    const setHook = (key: keyof SubsystemHooks, value: boolean) =>
        setHooks((h) => (h ? { ...h, [key]: value } : h));

    async function saveHooks() {
        if (!hooks)
            return;
        setHooksBusy(true);
        setHooksError("");
        setHooksMsg("");
        const res = await hubFetch<{ data: { hooks: SubsystemHooks } }>("/api/sms/hub/hooks", { method: "PUT", body: JSON.stringify(hooks) });
        if (res.ok && res.data?.data?.hooks) {
            setHooks(res.data.data.hooks);
            setHooksMsg(tr("Settings saved."));
        }
        else {
            setHooksError(hubErrorMessage(res.error, res.status));
        }
        setHooksBusy(false);
    }

    const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
        <label className="block text-sm">
            <span className="font-medium text-rm-dark">{tr(label)}</span>
            {children}
            {hint && <span className="block text-xs text-rm-muted mt-1">{tr(hint)}</span>}
        </label>
    );
    const inputCls = "rm-input mt-1 w-full";
    const numField = (label: string, hint: string | undefined, value: number, min: number, max: number, onChange: (v: number) => void) => (
        <Field label={label} hint={hint}>
            <input className={inputCls} type="number" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))}/>
        </Field>
    );

    return (<div className="max-w-4xl space-y-4">
      <div>
        <h1 className="text-[23px] text-rm-dark">{tr("SMS Hub")}</h1>
        <p className="text-sm text-rm-muted mt-1">{tr("Policy for the language-agnostic SMS Hub: OTP rules, per-purpose templates and batch limits for any frontend in any language.")}</p>
      </div>

      <Notice type="info">{tr("Status:")}&nbsp;<strong>{draft.enabled ? tr("Enabled") : tr("Disabled")}</strong></Notice>
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("General")}</h2>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set("enabled", e.target.checked)}/>
          {tr("Enable the SMS Hub")}
        </label>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label={tr("Default country code")} hint={tr("E.164 country code used to normalize local numbers, e.g. +98.")}>
            <input className={inputCls} dir="ltr" placeholder="+98" value={draft.defaultCountryCode} onChange={(e) => set("defaultCountryCode", e.target.value)}/>
          </Field>
          <Field label={tr("Application name")} hint={tr("Shown as {app_name} in templates (max 64 characters).")}>
            <input className={inputCls} dir="auto" maxLength={64} value={draft.appName} onChange={(e) => set("appName", e.target.value)}/>
          </Field>
          {numField(tr("Max notification length"), tr("1 to 2000 characters."), draft.maxNotificationLength, 1, 2000, (v) => set("maxNotificationLength", v))}
          {numField(tr("Max recipients per batch"), tr("1 to 100 recipients per /api/sms/hub/send call."), draft.maxRecipientsPerBatch, 1, 100, (v) => set("maxRecipientsPerBatch", v))}
        </div>
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input type="checkbox" className="mt-1" checked={draft.antiEnumeration} onChange={(e) => set("antiEnumeration", e.target.checked)}/>
          <span>
            {tr("Anti-enumeration")}
            <span className="block text-xs text-rm-muted mt-0.5">{tr("Respond identically whether or not an account exists, so phone numbers cannot be probed through the OTP flow.")}</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input type="checkbox" className="mt-1" checked={draft.requireClientTokenForBrowser} onChange={(e) => set("requireClientTokenForBrowser", e.target.checked)}/>
          <span>
            {tr("Require a client token for browser calls")}
            <span className="block text-xs text-rm-muted mt-0.5">{tr("Browser-originated OTP requests must carry the signed access_client device identity. Server-to-server Bearer callers are unaffected.")}</span>
          </span>
        </label>
      </div>

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("OTP policy")}</h2>
        <div className="grid sm:grid-cols-3 gap-3">
          {numField(tr("Code length"), tr("6 to 8 digits."), draft.otp.length, 6, 8, (v) => setOtp("length", v))}
          {numField(tr("Code lifetime (seconds)"), tr("60 to 600 seconds."), draft.otp.ttlSeconds, 60, 600, (v) => setOtp("ttlSeconds", v))}
          {numField(tr("Max verification attempts"), tr("3 to 10 attempts per challenge."), draft.otp.maxAttempts, 3, 10, (v) => setOtp("maxAttempts", v))}
          {numField(tr("Resend cooldown (seconds)"), tr("30 to 300 seconds between resends."), draft.otp.resendCooldownSeconds, 30, 300, (v) => setOtp("resendCooldownSeconds", v))}
          {numField(tr("Per phone per hour"), tr("1 to 20 codes per phone number each hour."), draft.otp.perPhonePerHour, 1, 20, (v) => setOtp("perPhonePerHour", v))}
          {numField(tr("Per IP per hour"), tr("1 to 50 codes per IP address each hour."), draft.otp.perIpPerHour, 1, 50, (v) => setOtp("perIpPerHour", v))}
        </div>
      </div>

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Subsystem SMS hooks")}</h2>
        <p className="text-xs text-rm-muted">{tr("Opt-in SMS notifications for LMS, Tickets and Forum/Assembly. Every hook is off by default.")}</p>
        <p className="text-xs text-rm-muted">{tr("Hooks only send when the Unified SMS Provider is enabled and configured and the Hub notification purpose is enabled.")}</p>
        {hooksError && <Notice type="error">{tr(hooksError)}</Notice>}
        {hooksMsg && <Notice type="success">{hooksMsg}</Notice>}
        {!hooks && <Spinner label={tr("Loading subsystem hooks…")}/>}
        {hooks && <>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="mt-1" checked={hooks.lms} onChange={(e) => setHook("lms", e.target.checked)}/>
            <span>
              {tr("LMS")}
              <span className="block text-xs text-rm-muted mt-0.5">{tr("Course enrollment, completion, quiz, assignment and certificate events.")}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="mt-1" checked={hooks.tickets} onChange={(e) => setHook("tickets", e.target.checked)}/>
            <span>
              {tr("Tickets")}
              <span className="block text-xs text-rm-muted mt-0.5">{tr("New tickets and replies between customers and support staff.")}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="mt-1" checked={hooks.assembly} onChange={(e) => setHook("assembly", e.target.checked)}/>
            <span>
              {tr("Forum / Assembly")}
              <span className="block text-xs text-rm-muted mt-0.5">{tr("New discussions, replies and mentions in the assembly forum.")}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm cursor-pointer border-t border-rm-border pt-3">
            <input type="checkbox" className="mt-1" checked={hooks.lmsRequireExplicitOptIn} onChange={(e) => setHook("lmsRequireExplicitOptIn", e.target.checked)}/>
            <span>
              {tr("Require explicit SMS opt-in for LMS")}
              <span className="block text-xs text-rm-muted mt-0.5">{tr("When enabled, LMS SMS is sent only when the user has an LMS notification preference row with channel 'sms', the matching trigger, and opt_in = 1. When disabled, LMS SMS is sent unless the user explicitly set opt_in = 0.")}</span>
            </span>
          </label>
          <div>
            <button type="button" className="rm-btn rm-btn-primary" style={{ background: "#656080", borderColor: "#656080" }} disabled={hooksBusy} onClick={saveHooks}>
              {hooksBusy ? tr("Saving…") : tr("Save hook settings")}
            </button>
          </div>
        </>}
      </div>

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Purposes")}</h2>
        <p className="text-xs text-rm-muted">{tr("Each purpose controls one OTP use case. Templates may use only the listed placeholders.")}</p>
        <div className="flex flex-wrap gap-1.5">
          {TEMPLATE_CHIPS.map((ph) => <span key={ph} className="rounded bg-rm-gray px-2 py-1 text-xs font-mono text-rm-dark" dir="ltr">{ph}</span>)}
        </div>
        {PURPOSES.map((p) => (
          <div key={p.id} className="border border-rm-border rounded p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="font-semibold text-sm text-rm-dark">{tr(p.label)}</span>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={draft.purposes[p.id].enabled} onChange={(e) => setPurpose(p.id, { enabled: e.target.checked })}/>
                {tr("Enabled")}
              </label>
            </div>
            {p.hint && <p className="text-xs text-rm-muted">{tr(p.hint)}</p>}
            <Field label={tr("Message template")} hint={tr("Up to 1000 characters. Empty means the default verification text.")}>
              <textarea className={`${inputCls} font-mono text-xs`} rows={2} dir="auto" maxLength={1000} value={draft.purposes[p.id].template} onChange={(e) => setPurpose(p.id, { template: e.target.value })}/>
            </Field>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label={tr("Provider template id")} hint={tr("Optional pattern/template id (max 128 characters).")}>
                <input className={inputCls} dir="ltr" maxLength={128} value={draft.purposes[p.id].templateId} onChange={(e) => setPurpose(p.id, { templateId: e.target.value })}/>
              </Field>
              <Field label={tr("Sender")} hint={tr("Optional per-purpose sender (max 64 characters).")}>
                <input className={inputCls} dir="ltr" maxLength={64} value={draft.purposes[p.id].sender} onChange={(e) => setPurpose(p.id, { sender: e.target.value })}/>
              </Field>
            </div>
          </div>
        ))}
      </div>

      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Frontend integration quick reference")}</h2>
        <p className="text-xs text-rm-muted">{tr("Protocol version:")} <code className="font-mono" dir="ltr">protocol_version: "1"</code>. {tr("Every hub endpoint answers with the same JSON envelope, so any language or framework can integrate with plain HTTP.")}</p>
        <ul className="text-xs text-rm-muted space-y-1 list-disc ps-5">
          <li><code dir="ltr">GET /api/sms/hub/capabilities</code> — {tr("public discovery of enabled purposes and limits.")}</li>
          <li><code dir="ltr">POST /api/sms/hub/otp/send</code> — {tr("issue a code for a purpose and phone.")}</li>
          <li><code dir="ltr">POST /api/sms/hub/otp/verify</code> — {tr("verify the code against the challenge token.")}</li>
          <li><code dir="ltr">POST /api/sms/hub/send</code> — {tr("send a transactional notification (207 on partial failure).")}</li>
        </ul>
        <p className="text-xs text-rm-muted">{tr("Browser flow:")} <code dir="ltr">GET /api/csrf</code> {tr("then send the")} <code dir="ltr">x-csrf-token</code> {tr("header with the session cookie and the signed access_client device identity.")}</p>
        <p className="text-xs text-rm-muted">{tr("Server-to-server flow:")} <code dir="ltr">Authorization: Bearer rma_…</code> {tr("with the sms:otp, sms:notify or sms:write scope.")}</p>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" className="rm-btn rm-btn-primary" style={{ background: "#656080", borderColor: "#656080" }} disabled={busy} onClick={save}>{busy ? tr("Saving…") : tr("Save changes")}</button>
      </div>
    </div>);
}