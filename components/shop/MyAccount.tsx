"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/client";
import { useStore } from "@/components/shop/StoreContext";
import FreeDownloadButton from "@/components/shop/FreeDownloadButton";
import AccountTickets from "@/components/shop/AccountTickets";
import AccountCoupons from "@/components/shop/AccountCoupons";
import AccountReferral from "@/components/shop/AccountReferral";
import AccountNotifications from "@/components/shop/AccountNotifications";
import TelegramIdentity from "@/components/shop/TelegramIdentity";
import TwoFactorCard from "@/components/security/TwoFactorCard";
const TABS = ["Dashboard", "Orders", "Downloads", "Tickets", "Coupons", "Referral", "Notifications", "Addresses", "Account details", "Security"];

// Raw fetch because the 401 second-factor payload (requires_second_factor,
// method, challenge_token) only exists on the error body, which the shared
// api() helper collapses into a bare Error.
const BASE_PATH: string = process.env.NEXT_PUBLIC_CMS_BASE_PATH ?? "";
async function fetchJson(path: string, payload?: Record<string, unknown>, method = "POST"): Promise<{ status: number; data: any }> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (method !== "GET" && method !== "HEAD") {
        try {
            const t = await fetch(`${BASE_PATH}/api/csrf`).then((r) => r.json());
            headers["x-csrf-token"] = String(t?.token || "");
        }
        catch { /* never block a request on CSRF priming */ }
    }
    const res = await fetch(`${BASE_PATH}${path}`, { method, headers, body: payload !== undefined ? JSON.stringify(payload) : undefined });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}
function AddrForm({ kind, title, addr, setField }: {
    kind: "billing" | "shipping";
    title: string;
    addr: any;
    setField: (kind: "billing" | "shipping", k: string, v: string) => void;
}) {
    const { t: tr } = useI18n();
    return (<div className="shop-card p-5">
      <h3 className="font-bold mb-3">{tr(title)}</h3>
      <div className="grid sm:grid-cols-2 gap-3 text-sm">
        {["first_name", "last_name", "company", "address_1", "address_2", "city", "state", "postcode", "country", ...(kind === "billing" ? ["email", "phone"] : [])].map((k) => (<label key={k} className={["company", "address_1", "address_2"].includes(k) ? "sm:col-span-2" : ""}>
            <span className="text-shop-muted capitalize">{tr(k.replace(/_/g, " "))}</span>
            <input className="shop-input mt-1" value={addr[kind][k] || ""} onChange={(e) => setField(kind, k, e.target.value)}/>
          </label>))}
      </div>
    </div>);
}
export default function MyAccount({ initialTicketId }: { initialTicketId?: number }) {
    const { t: tr, locale } = useI18n();
    const { money } = useStore();
    const [data, setData] = useState<any>(null);
    const [authed, setAuthed] = useState<boolean | null>(null);
    const [tab, setTab] = useState(initialTicketId ? "Tickets" : "Dashboard");
    const [login, setLogin] = useState({ username: "", password: "" });
    const [loginErr, setLoginErr] = useState("");
    const [addr, setAddr] = useState<any>({ billing: {}, shipping: {} });
    const [addrMsg, setAddrMsg] = useState("");
    const [mobile, setMobile] = useState("");
    const [mobileMsg, setMobileMsg] = useState("");
    const [mobileErr, setMobileErr] = useState(false);
    const [currentPassword, setCurrentPassword] = useState("");
    const [secondFactor, setSecondFactor] = useState("");
    const [needsSecondFactor, setNeedsSecondFactor] = useState(false);
    const [smsChallenge, setSmsChallenge] = useState<{ challenge_token: string; masked_phone: string } | null>(null);
    const [smsCode, setSmsCode] = useState("");
    async function load() {
        try {
            const d = await api("/api/storefront/account");
            setData(d);
            setAddr({ billing: { ...d.profile.billing }, shipping: { ...d.profile.shipping } });
            setAuthed(true);
            try {
                const m = await api<{ success: boolean; data: { mobile: string } }>("/api/access/account/mobile");
                setMobile(m.data?.mobile || d.profile?.billing?.phone || "");
            }
            catch { setMobile(d.profile?.billing?.phone || ""); }
        }
        catch {
            setAuthed(false);
        }
    }
    useEffect(() => { load(); }, []);
    async function saveMobile(e: React.FormEvent) {
        e.preventDefault();
        setMobileMsg(""); setMobileErr(false);
        try {
            const { status, data } = await fetchJson("/api/access/account/mobile", { mobile, ...(currentPassword ? { current_password: currentPassword } : {}) });
            // Map the security-relevant codes onto English source keys so both
            // locales render cleanly despite the backend's Persian literals.
            if (status === 409) {
                setMobileErr(true);
                setMobileMsg("Disable SMS second factor before changing your mobile number.");
                return;
            }
            if (status === 403) {
                setMobileErr(true);
                setMobileMsg("Current password is incorrect.");
                return;
            }
            if (data?.success) {
                setCurrentPassword("");
                setMobileMsg(String(data.message || ""));
                await load();
            }
            else {
                setMobileErr(true);
                setMobileMsg(String(data?.message || data?.error || ""));
            }
        }
        catch (err: any) {
            setMobileErr(true);
            setMobileMsg(err.message);
        }
    }
    async function doLogin(e: React.FormEvent) {
        e.preventDefault();
        setLoginErr("");
        try {
            const { status, data } = await fetchJson("/api/auth/login", { username: login.username, password: login.password, ...(secondFactor ? { second_factor: secondFactor } : {}) });
            if (status >= 200 && status < 300) {
                setSecondFactor("");
                setNeedsSecondFactor(false);
                await load();
                return;
            }
            if (data?.requires_second_factor) {
                if (data.method === "sms" && data.challenge_token) {
                    // Staged SMS second factor: dedicated verification step.
                    setSmsChallenge({ challenge_token: String(data.challenge_token), masked_phone: String(data.masked_phone || "") });
                    setSmsCode("");
                    setNeedsSecondFactor(false);
                    return;
                }
                // TOTP (or an SMS retry without a challenge): stay on the
                // credentials form with the second-factor input visible.
                setNeedsSecondFactor(true);
                setLoginErr(String(data?.error || data?.message_key || ""));
                return;
            }
            setLoginErr(String(data?.error || data?.message_key || ""));
        }
        catch (err: any) {
            setLoginErr(err.message);
        }
    }
    async function verifySms2fa(e: React.FormEvent) {
        e.preventDefault();
        setLoginErr("");
        try {
            const { status, data } = await fetchJson("/api/auth/2fa/verify", { challenge_token: smsChallenge?.challenge_token || "", code: smsCode });
            if (status >= 200 && status < 300) {
                setSmsChallenge(null);
                setSmsCode("");
                await load();
                return;
            }
            setLoginErr(String(data?.error || data?.message_key || ""));
            // 400/410 mean the code or challenge is dead — clear the input;
            // 429 is a temporary lockout, so keep what was typed.
            if (status === 400 || status === 410)
                setSmsCode("");
        }
        catch (err: any) {
            setLoginErr(err.message);
        }
    }
    async function saveAddresses(e: React.FormEvent) {
        e.preventDefault();
        try {
            await api("/api/storefront/account", { method: "PUT", body: JSON.stringify(addr) });
            setAddrMsg("Addresses saved.");
            load();
        }
        catch (err: any) {
            setAddrMsg(err.message);
        }
    }
    if (authed === null)
        return <div className="shop-card h-64 animate-pulse bg-shop-border/40"/>;
    if (!authed) {
        return (<div className="max-w-md mx-auto shop-card p-8 space-y-4">
        <h1 className="text-2xl font-extrabold">{tr("My account")}</h1>
        <p className="text-sm text-shop-muted">{tr("Log in to see your orders, free downloads and addresses.")}</p>
        {smsChallenge ? (<form onSubmit={verifySms2fa} className="space-y-3">
          <p className="text-sm text-shop-muted" dir="ltr">{tr("Code sent to {phone}", { phone: smsChallenge.masked_phone })}</p>
          <input className="shop-input" dir="ltr" inputMode="numeric" maxLength={8} placeholder={tr("Verification code")} value={smsCode} onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, ""))} autoComplete="one-time-code" required/>
          <p className="text-xs text-shop-muted">{tr("Enter the 6 to 8 digit SMS code, or a recovery code.")}</p>
          {loginErr && <p className="text-sm font-semibold text-shop-red">{tr(loginErr)}</p>}
          <button className="shop-btn shop-btn-primary w-full">{tr("Confirm")}</button>
          <button type="button" className="text-sm underline text-shop-muted" onClick={() => { setSmsChallenge(null); setSmsCode(""); setLoginErr(""); }}>{tr("Cancel and start over")}</button>
        </form>) : (<form onSubmit={doLogin} className="space-y-3">
          <input className="shop-input" placeholder={tr("Username or email")} value={login.username} onChange={(e) => setLogin({ ...login, username: e.target.value })}/>
          <input className="shop-input" type="password" placeholder={tr("Password")} value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })}/>
          {needsSecondFactor && (<>
            <input className="shop-input" dir="ltr" maxLength={12} placeholder={tr("Second factor code")} value={secondFactor} onChange={(e) => setSecondFactor(e.target.value.replace(/[^0-9A-Za-z-]/g, ""))} autoComplete="one-time-code" required/>
            <p className="text-xs text-shop-muted">{tr("Enter the 6-digit code from your authenticator app, or a recovery code.")}</p>
          </>)}
          {loginErr && <p className="text-sm font-semibold text-shop-red">{tr(loginErr)}</p>}
          <button className="shop-btn shop-btn-primary w-full">{tr("Log in")}</button>
        </form>)}
        <p className="text-xs text-shop-muted">{tr("Or use the full")}{" "}<Link href="/auth/sign-in" className="text-shop-purple font-semibold underline">{tr("workspace sign-in page")}</Link>.</p>
      </div>);
    }
    const u = data.user;
    const setAddrField = (kind: "billing" | "shipping", k: string, v: string) => setAddr((a: any) => ({ ...a, [kind]: { ...a[kind], [k]: v } }));
    return (<div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-3xl font-extrabold">{tr("My account")}</h1>
        <p className="text-sm text-shop-muted">{tr("Hello")}{" "}<strong className="text-shop-ink">{u.display_name}</strong> · <button className="text-shop-purple font-semibold hover:underline" onClick={async () => { await api("/api/auth/logout", { method: "POST" }); window.location.href = "/collection"; }}>{tr("Log out")}</button></p>
      </div>
      <div className="ry-tab-strip" aria-label={tr("Account sections")}>
        {TABS.map((t) => (<button key={t} onClick={() => setTab(t)} className="ry-tab" aria-pressed={tab === t}>{tr(t)}</button>))}
      </div>

      {tab === "Dashboard" && (<div className="grid sm:grid-cols-3 gap-4">
          <div className="shop-card p-5"><p className="text-shop-muted text-sm">{tr("Orders")}</p><p className="text-3xl font-extrabold text-shop-purple">{data.orders.length}</p><button className="text-sm font-semibold text-shop-purple hover:underline mt-1" onClick={() => setTab("Orders")}>{tr("View orders")}</button></div>
          <div className="shop-card p-5"><p className="text-shop-muted text-sm">{tr("Downloads available")}</p><p className="text-3xl font-extrabold text-shop-green">{data.freeDownloads.length}</p><button className="text-sm font-semibold text-shop-purple hover:underline mt-1" onClick={() => setTab("Downloads")}>{tr("Go to downloads")}</button></div>
          <div className="shop-card p-5"><p className="text-shop-muted text-sm">{tr("Total spent")}</p><p className="text-3xl font-extrabold text-shop-magenta">{money(data.orders.filter((o: any) => ["processing", "completed"].includes(o.status)).reduce((a: number, o: any) => a + o.total, 0))}</p></div>
        </div>)}

      {tab === "Orders" && (<div className="shop-card overflow-x-auto">
          {data.orders.length === 0 ? <p className="p-8 text-shop-muted text-sm">{tr("No orders yet.")}</p> : (<table className="shop-table min-w-[560px]">
              <thead><tr><th>{tr("Order")}</th><th>{tr("Date")}</th><th>{tr("Status")}</th><th>{tr("Total")}</th><th /></tr></thead>
              <tbody>
                {data.orders.map((o: any) => (<tr key={o.id}>
                    <td className="font-bold text-shop-purple">#{o.number}</td>
                    <td>{new Date(o.created_at).toLocaleDateString(locale === "fa" ? "fa-IR" : "en-US")}</td>
                    <td><span className="shop-badge bg-shop-purple/10 text-shop-purple capitalize">{tr(o.status)}</span></td>
                    <td className="font-semibold">{money(o.total)} {" "}{tr("for")}{" "}{o.items.reduce((a: number, i: any) => a + i.quantity, 0)} {" "}{tr("item(s)")}</td>
                    <td><Link className="text-sm font-semibold text-shop-purple hover:underline" href={`/purchase/receipt/${o.id}`}>{tr("View")}</Link></td>
                  </tr>))}
              </tbody>
            </table>)}
        </div>)}

      {tab === "Downloads" && (<div className="space-y-6">
          <div className="shop-card p-5">
            <h2 className="font-extrabold text-lg mb-1">{tr("Available downloads")}</h2>
            <p className="text-sm text-shop-muted mb-4">{tr("Free products and eligible purchases, ready for you.")}</p>
            {data.freeDownloads.length === 0 ? <p className="text-sm text-shop-muted">{tr("No free downloads are currently available.")}</p> : (<div className="grid sm:grid-cols-2 gap-4">
                {data.freeDownloads.map(({ product, state }: any) => (<div key={product.id} className="border border-shop-border rounded-lg p-4 flex gap-3">
                    {product.images?.[0] && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={product.images[0].src} alt="" className="w-16 h-16 rounded object-cover"/>)}
                    <div className="flex-1 space-y-2">
                      <Link href={`/collection/items/${product.slug}`} className="font-bold hover:text-shop-purple block">{product.name}</Link>
                      <FreeDownloadButton product={product} state={state} compact/>
                    </div>
                  </div>))}
              </div>)}
          </div>
          {data.historyEnabled && (<div className="shop-card p-5">
              <h2 className="font-extrabold text-lg mb-1">{tr(data.historyTitle)}</h2>
              <p className="text-sm text-shop-muted mb-3">{tr(data.historyMessage)}</p>
              {data.history.length === 0 ? <p className="text-sm text-shop-muted">{tr("You haven't downloaded anything yet.")}</p> : (<table className="shop-table">
                  <thead><tr><th>{tr("Product")}</th><th>{tr("Date")}</th><th>{tr("Method")}</th></tr></thead>
                  <tbody>
                    {data.history.map((h: any) => (<tr key={h.id}>
                        <td><Link href={`/collection/items/${h.product_slug}`} className="font-semibold text-shop-purple hover:underline">{h.product_name}</Link></td>
                        <td>{new Date(h.created_at).toLocaleString(locale === "fa" ? "fa-IR" : "en-US")}</td>
                        <td className="capitalize">{tr(h.method)}</td>
                      </tr>))}
                  </tbody>
                </table>)}
            </div>)}
        </div>)}

      {tab === "Tickets" && <AccountTickets initialTicketId={initialTicketId} />}
      {tab === "Coupons" && <AccountCoupons />}
      {tab === "Referral" && <AccountReferral />}
      {tab === "Notifications" && <AccountNotifications />}

      {tab === "Addresses" && (<form onSubmit={saveAddresses} className="space-y-4">
          <div className="grid lg:grid-cols-2 gap-4">
            <AddrForm kind="billing" title={tr("Billing address")} addr={addr} setField={setAddrField}/>
            <AddrForm kind="shipping" title={tr("Shipping address")} addr={addr} setField={setAddrField}/>
          </div>
          {addrMsg && <p className="text-sm font-semibold text-shop-green">{tr(addrMsg)}</p>}
          <button className="shop-btn shop-btn-primary">{tr("Save addresses")}</button>
        </form>)}

      {tab === "Account details" && (<div className="shop-card p-5 max-w-lg space-y-3 text-sm">
          <p><span className="text-shop-muted">{tr("Username:")}</span> <strong>{u.username}</strong></p>
          <p><span className="text-shop-muted">{tr("Display name:")}</span> <strong>{u.display_name}</strong></p>
          <p><span className="text-shop-muted">{tr("Email:")}</span> <strong>{u.email || "—"}</strong></p>
          <form onSubmit={saveMobile} className="pt-3 border-t border-shop-border space-y-2">
            <label className="block">
              <span className="text-shop-muted">{tr("Mobile number")} <span className="text-shop-red">*</span></span>
              <input className="shop-input mt-1" dir="ltr" inputMode="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} required/>
            </label>
            <label className="block">
              <span className="text-shop-muted">{tr("Current password")}</span>
              <input className="shop-input mt-1" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)}/>
            </label>
            <p className="text-xs text-shop-muted">{tr("Required for accounts that have a password. Passwordless mobile-only accounts may leave it blank.")}</p>
            <p className="text-xs text-shop-muted">{tr("Changing your mobile also changes your username. Sign in with the new number afterwards.")}</p>
            {mobileMsg && <p className={`text-sm font-semibold ${mobileErr ? "text-shop-red" : "text-shop-green"}`}>{tr(mobileMsg)}</p>}
            <button className="shop-btn shop-btn-primary" type="submit">{tr("Save mobile")}</button>
          </form>
          <TelegramIdentity />
          <p className="text-xs text-shop-muted pt-2">{tr("Profile fields are managed on your workspace")}{" "}<Link href="/studio/profile" className="text-shop-purple underline">{tr("profile screen")}</Link>.</p>
        </div>)}

      {tab === "Security" && <TwoFactorCard variant="shop" userRole={u.role} defaultPhone={mobile}/>}
    </div>);
}
