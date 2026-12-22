"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/client";
import { postLoginDestination } from "@/lib/access/post-login-redirect";
import BrandMark from "@/components/BrandMark";
import LanguageSwitch from "@/components/LanguageProvider";
import PasswordMeter from "@/components/PasswordMeter";

type Step = "identifier" | "password" | "otp" | "forgot" | "change" | "setup" | "register" | "sms2fa";

interface AuthData {
    has_password?: boolean;
    has_account?: boolean;
    login_method?: string;
    ttl?: number;
    jwt?: string;
    back_url?: string;
}

const digitsOnly = (v: string) => v.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/\D/g, "");

// Raw fetch because the shared api() helper collapses non-2xx bodies into a
// bare Error, while the staged 2FA challenge payload only exists on the 401
// body. Both login endpoints are CSRF-exempt public auth routes.
const BASE_PATH: string = process.env.NEXT_PUBLIC_CMS_BASE_PATH ?? "";
async function postLoginJson(path: string, payload: Record<string, unknown>): Promise<{ status: number; data: any }> {
    const res = await fetch(`${BASE_PATH}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

export default function LoginPage() {
    const { t: tr } = useI18n();
    const router = useRouter();

    const [step, setStep] = useState<Step>("identifier");
    const [identifier, setIdentifier] = useState("");
    const [password, setPassword] = useState("");
    const [secondFactor, setSecondFactor] = useState("");
    const [smsChallenge, setSmsChallenge] = useState<{ challenge_token: string; masked_phone: string } | null>(null);
    const [code, setCode] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [resetJwt, setResetJwt] = useState("");
    const [resetKey, setResetKey] = useState("");
    const [jwt, setJwt] = useState("");
    const [message, setMessage] = useState("");
    const [codeLength, setCodeLength] = useState(6);
    const [ttl, setTtl] = useState(0);
    const [backUrl, setBackUrl] = useState("");
    const [setupToken, setSetupToken] = useState("");
    const [siteTitle, setSiteTitle] = useState("Rayomand CMS");
    const [email, setEmail] = useState("");
    const [username, setUsername] = useState("");
    const [canRegister, setCanRegister] = useState(false);
    const [referralCode, setReferralCode] = useState("");
    // Set when /api/auth/login answers 401 requires_second_factor with
    // method "totp": the user stays on this step and the second-factor input
    // appears instead of a generic error.
    const [core2fa, setCore2fa] = useState(false);

    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [checking, setChecking] = useState(true);
    const [showPassword, setShowPassword] = useState(false);
    const codeRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        const ref = new URLSearchParams(window.location.search).get("ref") || "";
        setReferralCode(ref);
        api<{ required: boolean; can_register: boolean }>("/api/auth/setup").then(data => {
            setCanRegister(!!data.can_register);
            if (data.required) setStep("setup");
        }).catch(err => setError(err.message)).finally(() => setChecking(false));
    }, []);

    useEffect(() => {
        if (step !== "otp" && step !== "forgot") return;
        if (ttl <= 0) return;
        const t = setTimeout(() => setTtl((v) => v - 1), 1000);
        return () => clearTimeout(t);
    }, [ttl, step]);

    useEffect(() => {
        if (step === "otp" || step === "sms2fa") codeRef.current?.focus();
    }, [step]);

    async function authenticate(extra: Record<string, any> = {}, nextStep?: Step) {
        setError(""); setBusy(true);
        try {
            const data = await api<{ success: boolean; message: string | null; data: AuthData }>("/api/access/authenticate", {
                method: "POST",
                body: JSON.stringify({ identifier, back_url: window.location.origin + "/studio", ...extra }),
            });
            const d = data.data || {};
            if (!data.success) { setError(data.message || ""); setBusy(false); return; }
            if (d.jwt) setJwt(d.jwt);
            if (d.ttl) setTtl(Number(d.ttl));
            if (d.back_url) setBackUrl(d.back_url);
            if (data.message) setMessage(data.message);
            const method = d.login_method || "otp";
            if (nextStep) setStep(nextStep);
            else if (d.jwt && method === "otp") setStep(extra.forget ? "forgot" : "otp");
            else if (method === "password") setStep("password");
            else setStep("otp");
        } catch (err: any) {
            // A session that appeared after the page loaded (for example,
            // signed in from another tab) must route into the app instead of
            // dead-ending on the "already signed in" rejection banner.
            const me = await api<{ user: unknown }>("/api/auth/me").catch(() => null);
            if (me?.user) { router.replace(postLoginDestination()); return; }
            setError(err.message || "Something went wrong");
        }
        setBusy(false);
    }

    async function submitPassword(e: React.FormEvent) {
        e.preventDefault(); setError(""); setBusy(true);
        try {
            const { data } = await postLoginJson("/api/access/login/password", { identifier, password, second_factor: secondFactor });
            if (data?.success) { finish(); return; }
            const d = data?.data || {};
            if (d.requires_second_factor && d.challenge_token) {
                setSmsChallenge({ challenge_token: String(d.challenge_token), masked_phone: String(d.masked_phone || "") });
                setCode(""); setStep("sms2fa"); setBusy(false); return;
            }
            setError(String(data?.message || "Something went wrong")); setBusy(false);
        } catch (err: any) { setError(err.message || "Something went wrong"); setBusy(false); }
    }

    async function submitSms2fa(e?: React.FormEvent) {
        e?.preventDefault(); setError(""); setBusy(true);
        try {
            const data = await api<{ user?: unknown }>("/api/auth/2fa/verify", {
                method: "POST",
                body: JSON.stringify({ challenge_token: smsChallenge?.challenge_token || "", code }),
            });
            if (data?.user) { finish(); return; }
            setError("Something went wrong"); setCode("");
        } catch (err: any) { setError(err.message || "Something went wrong"); setCode(""); }
        setBusy(false);
    }

    async function submitOtp(e?: React.FormEvent, submitted?: string) {
        e?.preventDefault(); setError(""); setBusy(true);
        const value = submitted ?? code;
        try {
            await api("/api/access/login/otp", { method: "POST", body: JSON.stringify({ jwt, code: value }) });
            finish();
        } catch (err: any) { setError(err.message || "Something went wrong"); setBusy(false); setCode(""); }
    }

    async function submitForgot(e?: React.FormEvent, submitted?: string) {
        e?.preventDefault(); setError(""); setBusy(true);
        const value = submitted ?? code;
        try {
            const data = await api<{ success: boolean; message: string | null; data: { jwt: string; reset_key: string } }>("/api/access/auth/forgot/verify", {
                method: "POST", body: JSON.stringify({ jwt, code: value }),
            });
            if (!data.success) { setError(data.message || ""); setBusy(false); setCode(""); return; }
            setResetJwt(data.data.jwt); setResetKey(data.data.reset_key);
            setStep("change");
        } catch (err: any) { setError(err.message || "Something went wrong"); setCode(""); }
        setBusy(false);
    }

    async function submitChange(e: React.FormEvent) {
        e.preventDefault(); setError("");
        if (newPassword !== confirmPassword) { setError(tr("رمز عبور و تکرار رمز عبور یکسان نیستند.")); return; }
        setBusy(true);
        try {
            await api("/api/access/auth/forgot/change", {
                method: "POST",
                body: JSON.stringify({ jwt: resetJwt, reset_key: resetKey, password_1: newPassword, password_2: confirmPassword }),
            });
            finish();
        } catch (err: any) { setError(err.message || "Something went wrong"); setBusy(false); }
    }

    async function submitCore(e: React.FormEvent) {
        e.preventDefault(); setError(""); setBusy(true);
        try {
            const { status, data } = await postLoginJson(`/api/auth/${step === "setup" ? "setup" : "login"}`, {
                username, password, email, setup_token: setupToken, site_title: siteTitle,
                ...(secondFactor ? { second_factor: secondFactor } : {}),
            });
            if (status >= 200 && status < 300) { finish(); return; }
            if (data?.requires_second_factor && data.challenge_token) {
                setSmsChallenge({ challenge_token: String(data.challenge_token), masked_phone: String(data.masked_phone || "") });
                setCode(""); setStep("sms2fa"); setBusy(false); return;
            }
            if (data?.requires_second_factor && data.method === "totp") {
                // No challenge token: TOTP is pending. Keep the user on this
                // step with the second-factor input instead of an error.
                setCore2fa(true);
                setError(String(data?.error || data?.message_key || ""));
                setBusy(false);
                return;
            }
            setError(String(data?.error || data?.message_key || "Something went wrong")); setBusy(false);
        } catch (err: any) { setError(err.message || "Something went wrong"); setBusy(false); }
    }

    async function submitRegister(e: React.FormEvent) {
        e.preventDefault();
        setError("");
        if (password !== confirmPassword) { setError(tr("Passwords do not match.")); return; }
        setBusy(true);
        try {
            await api("/api/auth/register", {
                method: "POST",
                body: JSON.stringify({ username, email, password, ref: referralCode }),
            });
            finish();
        } catch (err: any) { setError(err.message || "Something went wrong"); }
        setBusy(false);
    }

    async function submitTelegram() {
        const initData = window.Telegram?.WebApp?.initData;
        if (!initData) { setError(tr("Open this page inside your Telegram bot to sign in.")); return; }
        setError(""); setBusy(true);
        try {
            await api("/api/auth/telegram", { method: "POST", body: JSON.stringify({ initData }) });
            finish();
        } catch (err: any) { setError(err.message || "Something went wrong"); setBusy(false); }
    }

    function finish() {
        router.push(postLoginDestination(backUrl));
        router.refresh();
    }

    const title =
        step === "setup" ? tr("Your own beginning.")
        : step === "password" ? tr("Enter your password.")
        : step === "sms2fa" ? tr("Enter the code.")
        : step === "otp" ? tr("Enter the code.")
        : step === "forgot" ? tr("Reset your password.")
        : step === "change" ? tr("Choose a new password.")
        : step === "register" ? tr("Create your account.")
        : tr("Welcome back.");

    const subtitle =
        step === "setup" ? tr("Create the first owner. Your PostgreSQL workspace starts empty, without demo accounts or content.")
        : step === "password" ? tr("Sign in with your password to continue.")
        : step === "otp" ? message
        : step === "forgot" ? message
        : step === "change" ? tr("Use at least 8 characters with an uppercase letter, a lowercase letter, a digit and a symbol.")
        : step === "register" ? tr("Choose a username, email and password to join this workspace.")
        : tr("Sign in with your mobile, email or username.");

    return <div className="ry-login" data-auth-ready={checking ? "0" : "1"}>
    <div className="rayomand-login-language"><LanguageSwitch /></div>
    <section className="ry-login-story" aria-label={tr("Rayomand CMS workspace")}>
      <div className="ry-login-brand"><BrandMark /><strong>{tr("Rayomand CMS")}</strong></div>
      <div><h2>{tr("A little space.")}<br />{tr("A lot of possibility.")}</h2><p>{tr("Write your next story, build a collection and make something worth sharing. All in one calm workspace.")}</p></div>
      <span className="ry-login-foot">{tr("PUBLISH · CREATE · CONNECT")}</span>
    </section>
    <main className="ry-login-form"><div>
      <p className="ry-eyebrow">{tr("Your creative workspace")}</p>
      <h1>{title}</h1>
      <p className="text-sm text-rm-muted mb-8" dir={step === "otp" || step === "forgot" ? "rtl" : undefined}>{subtitle || tr("Sign in and pick up where you left off.")}</p>
      {error && <div className="ry-notice bg-red-50 text-rm-red" role="alert">{tr(error)}</div>}

      {step === "setup" && <form onSubmit={submitCore} className="space-y-5">
        <div><label htmlFor="setup-token" className="block text-sm font-medium mb-2">{tr("Setup token")}</label><input id="setup-token" type="password" className="rm-input" value={setupToken} onChange={e => setSetupToken(e.target.value)} autoComplete="off" required /><p className="text-xs text-rm-muted mt-2">{tr("Read SETUP_TOKEN from your private .env file. Never share it.")}</p></div>
        <div><label htmlFor="site-title" className="block text-sm font-medium mb-2">{tr("Workspace name")}</label><input id="site-title" className="rm-input" value={siteTitle} onChange={e => setSiteTitle(e.target.value)} required /></div>
        <div><label htmlFor="login-username" className="block text-sm font-medium text-rm-text mb-2">{tr("Username")}</label><input id="login-username" className="rm-input" value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" required /></div>
        <div><label htmlFor="login-email" className="block text-sm font-medium text-rm-text mb-2">{tr("Email")}</label><input id="login-email" type="email" className="rm-input" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required /></div>
        <div><label htmlFor="login-password" className="block text-sm font-medium text-rm-text mb-2">{tr("Password")}</label><input id="login-password" type="password" className="rm-input" value={password} onChange={e => setPassword(e.target.value)} minLength={12} autoComplete="new-password" required /></div>
        {core2fa && <div>
          <label htmlFor="ry-core-second-factor" className="block text-sm font-medium text-rm-text mb-2">{tr("Second factor code")}</label>
          <input id="ry-core-second-factor" type="text" className="rm-input tracking-[0.3em] text-center" value={secondFactor} onChange={e => setSecondFactor(e.target.value.replace(/[^0-9A-Za-z-]/g, "").slice(0, 12))} autoComplete="one-time-code" maxLength={12} dir="ltr" placeholder="••••••" required />
          <p className="text-xs text-rm-muted mt-2">{tr("Enter the 6-digit code from your authenticator app, or a recovery code.")}</p>
        </div>}
        <button type="submit" disabled={busy || checking} className="rm-btn rm-btn-primary w-full">{checking ? tr("Checking database…") : busy ? tr("Please wait…") : tr("Create workspace")}</button>
      </form>}

      {step === "register" && <form onSubmit={submitRegister} className="space-y-5">
        <div><label htmlFor="register-username" className="block text-sm font-medium text-rm-text mb-2">{tr("Username")}</label><input id="register-username" className="rm-input" value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" autoFocus required minLength={3}/></div>
        <div><label htmlFor="register-email" className="block text-sm font-medium text-rm-text mb-2">{tr("Email")}</label><input id="register-email" type="email" className="rm-input" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required/></div>
        <div><label htmlFor="register-password" className="block text-sm font-medium text-rm-text mb-2">{tr("Password")}</label><input id="register-password" type="password" className="rm-input" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" minLength={12} required/><PasswordMeter value={password}/></div>
        <div><label htmlFor="register-confirm" className="block text-sm font-medium text-rm-text mb-2">{tr("Confirm your password")}</label><input id="register-confirm" type="password" className="rm-input" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} autoComplete="new-password" minLength={12} required/></div>
        <button type="submit" disabled={busy || checking} className="rm-btn rm-btn-primary w-full">{busy ? tr("Please wait…") : tr("Create account")}</button>
      </form>}

      {step === "identifier" && <><form onSubmit={(e) => { e.preventDefault(); authenticate(); }} className="space-y-5">
        <div>
          <label htmlFor="ry-identifier" className="block text-sm font-medium text-rm-text mb-2">{tr("Mobile, username or email")}</label>
          <input id="ry-identifier" className="rm-input" value={identifier} onChange={e => setIdentifier(e.target.value)} autoComplete="username" autoFocus required dir="ltr" placeholder="0912… / you@site.com" />
        </div>
        <button type="submit" disabled={busy || checking || !identifier.trim()} className="rm-btn rm-btn-primary w-full">{busy ? tr("Please wait…") : tr("Continue")}</button>
      </form>
      <div className="mt-4">
        <button type="button" className="rm-btn rm-btn-secondary w-full" onClick={submitTelegram} disabled={busy}>{tr("Continue with Telegram")}</button>
      </div>
      {canRegister && <div className="mt-4">
        <button type="button" className="rm-btn rm-btn-secondary w-full" onClick={() => { setError(""); setPassword(""); setConfirmPassword(""); setStep("register"); }} disabled={busy || checking}>{tr("Create account")}</button>
      </div>}
      </>}

      {step === "password" && <form onSubmit={submitPassword} className="space-y-5">
        <div>
          <label htmlFor="ry-password" className="block text-sm font-medium text-rm-text mb-2">{tr("Password")}</label>
          <div className="relative">
            <input id="ry-password" type={showPassword ? "text" : "password"} className="rm-input pe-12" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" autoFocus required />
            <button type="button" onClick={() => setShowPassword(s => !s)} className="absolute inset-y-0 end-3 text-xs text-rm-muted" aria-label={tr("Toggle password visibility")}>{showPassword ? tr("Hide") : tr("Show")}</button>
          </div>
        </div>
        <div>
          <label htmlFor="ry-second-factor" className="block text-sm font-medium mb-2">{tr("Authenticator code (if enabled)")}</label>
          <input id="ry-second-factor" type="text" className="rm-input tracking-[0.3em] text-center" value={secondFactor} onChange={e => setSecondFactor(e.target.value.replace(/[^0-9A-Za-z-]/g, "").slice(0, 12))} autoComplete="one-time-code" maxLength={12} dir="ltr" placeholder="••••••" />
          <p className="text-xs text-rm-muted mt-2">{tr("Leave empty unless this account uses an authenticator app or SMS. A recovery code also works.")}</p>
        </div>
        <button type="submit" disabled={busy || !password} className="rm-btn rm-btn-primary w-full">{busy ? tr("Please wait…") : tr("Sign in")}</button>
        <div className="flex flex-col gap-2 text-sm">
          <button type="button" className="text-rm-blue font-medium text-start" onClick={() => authenticate({ force_otp: 1 })}>{tr("Sign in with a one-time code")}</button>
          <button type="button" className="text-rm-blue font-medium text-start" onClick={() => authenticate({ forget: 1 })}>{tr("Forgot your password?")}</button>
        </div>
      </form>}

      {(step === "otp" || step === "forgot") && <form onSubmit={step === "forgot" ? submitForgot : submitOtp} className="space-y-5">
        <div>
          <label htmlFor="ry-code" className="block text-sm font-medium text-rm-text mb-2">{tr("Verification code")}</label>
          <input id="ry-code" ref={codeRef} className="rm-input text-center tracking-[0.4em]" inputMode="numeric" dir="ltr" autoComplete="one-time-code" maxLength={8} value={code} onChange={e => setCode(digitsOnly(e.target.value).slice(0, 8))} required />
        </div>
        <button type="submit" disabled={busy || code.length < codeLength} className="rm-btn rm-btn-primary w-full">{busy ? tr("Please wait…") : tr("Confirm")}</button>
        <div className="flex items-center justify-between gap-3 text-sm">
          <button type="button" disabled={ttl > 0 || busy} className="text-rm-blue font-medium disabled:text-rm-muted disabled:font-normal" onClick={() => authenticate(step === "forgot" ? { forget: 1, force_otp: 1 } : { force_otp: 1 })}>{ttl > 0 ? tr("Resend in {s}s", { s: ttl }) : tr("Resend code")}</button>
          {step === "otp" && <button type="button" className="text-rm-muted hover:text-rm-blue" onClick={() => setStep("password")}>{tr("Use password instead")}</button>}
        </div>
      </form>}

      {step === "sms2fa" && smsChallenge && <form onSubmit={submitSms2fa} className="space-y-5">
        <p className="text-sm text-rm-muted" dir="ltr">{tr("Code sent to {phone}", { phone: smsChallenge.masked_phone })}</p>
        <div>
          <label htmlFor="ry-sms-code" className="block text-sm font-medium mb-2">{tr("Verification code")}</label>
          <input id="ry-sms-code" ref={codeRef} className="rm-input text-center tracking-[0.4em]" inputMode="numeric" dir="ltr" autoComplete="one-time-code" maxLength={8} value={code} onChange={e => setCode(digitsOnly(e.target.value).slice(0, 8))} required />
          <p className="text-xs text-rm-muted mt-2">{tr("Enter the SMS code to finish signing in.")}</p>
        </div>
        <button type="submit" disabled={busy || code.length < codeLength} className="rm-btn rm-btn-primary w-full">{busy ? tr("Please wait…") : tr("Confirm")}</button>
      </form>}

      {step === "change" && <form onSubmit={submitChange} className="space-y-5">
        <div><label htmlFor="ry-new" className="block text-sm font-medium text-rm-text mb-2">{tr("New password")}</label><input id="ry-new" type="password" className="rm-input" value={newPassword} onChange={e => setNewPassword(e.target.value)} autoComplete="new-password" required /><PasswordMeter value={newPassword}/></div>
        <div><label htmlFor="ry-confirm" className="block text-sm font-medium text-rm-text mb-2">{tr("Confirm password")}</label><input id="ry-confirm" type="password" className="rm-input" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} autoComplete="new-password" required /></div>
        <button type="submit" disabled={busy || !newPassword || !confirmPassword} className="rm-btn rm-btn-primary w-full">{busy ? tr("Please wait…") : tr("Save password")}</button>
      </form>}

      <div className="mt-6 flex items-center justify-between gap-4 text-sm">
        <a href="/" className="text-rm-muted hover:text-rm-blue">{tr("← Back to site")}</a>
        {step !== "identifier" && step !== "setup" && <button className="text-rm-blue font-medium" onClick={() => { setStep("identifier"); setError(""); setCode(""); setMessage(""); setPassword(""); setSmsChallenge(null); }}>{tr("Start over")}</button>}
      </div>
    </div></main>
  </div>;
}
