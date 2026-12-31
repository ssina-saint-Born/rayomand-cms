"use client";
import { useI18n } from "@/components/LanguageProvider";

import React, { useEffect, useRef, useState } from "react";
import { api, apiFetch } from "@/lib/client";
import { PageHeader, Spinner, Notice } from "./ui";
import {
    buildAiFixPrompt,
    buildAiStarterPrompt,
    type ContractWarning,
    type FrontendStackProfile,
} from "@/lib/theme/public-api-contract";

interface ThemeListing {
    slug: string;
    name: string;
    description: string;
    version: string;
    source: "builtin" | "declarative" | "coded";
    license: "free" | "premium";
    product?: string;
    active: boolean;
    unlocked: boolean;
    tokens: Record<string, any>;
    layout: Record<string, any>;
}

const TABS = [
    { id: "themes", label: "Themes" },
    { id: "license", label: "Buy & install" },
    { id: "headless", label: "Headless & engine" },
];

export default function ThemesManager() {
    const { t: tr } = useI18n();
    const [tab, setTab] = useState("themes");
    const [themes, setThemes] = useState<ThemeListing[]>([]);
    const [active, setActive] = useState("");
    const [engine, setEngine] = useState("declarative");
    const [loading, setLoading] = useState(true);
    const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

    async function load() {
        setLoading(true);
        try {
            const data = await api<{ themes: ThemeListing[]; active: string; engine: string }>("/api/content/themes");
            setThemes(data.themes);
            setActive(data.active);
            setEngine(data.engine);
        }
        catch (e: any) {
            setMsg({ type: "error", text: e.message });
        }
        setLoading(false);
    }
    useEffect(() => { load(); }, []);

    async function activate(slug: string) {
        try {
            await api("/api/content/themes", { method: "POST", body: JSON.stringify({ activate: slug }) });
            setMsg({ type: "success", text: "Theme activated." });
            await load();
        }
        catch (e: any) {
            setMsg({ type: "error", text: e.message });
        }
    }

    return (<div>
      <PageHeader title={tr("Themes")}/>
      {msg && <Notice type={msg.type}>{msg.text}</Notice>}
      <div className="flex flex-wrap gap-2 mb-5">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`rm-btn ${tab === t.id ? "rm-btn-primary" : "rm-btn-secondary"}`}>
            {tr(t.label)}
          </button>
        ))}
      </div>
      {loading ? <Spinner /> : (
        <>
          {tab === "themes" && <ThemesTab themes={themes} activate={activate} reload={load} flash={setMsg} goToLicense={() => setTab("license")}/>}
          {tab === "license" && <InstallTab reload={load} flash={setMsg}/>}
          {tab === "headless" && <HeadlessTab engine={engine} setEngine={setEngine} flash={setMsg}/>}
        </>
      )}
    </div>);
}

function ThemeSwatch({ theme }: { theme: ThemeListing }) {
    const t = theme.tokens || {};
    const radius = Number(t.radius ?? 20);
    return (<div className="h-36 flex flex-col overflow-hidden" style={{ background: t.bg || "#f3f5f1", borderRadius: 0 }}>
      <div className="h-9 flex items-center justify-between px-3 text-sm font-semibold" style={{ background: t.headerBg || "#fff", color: t.headerText || "#273c36" }}>
        <span>{theme.name}</span>
        {theme.license === "premium" && <span style={{ fontSize: 10, opacity: 0.7 }}>PRO</span>}
      </div>
      <div className="flex-1 p-3" style={{ background: t.bg || "#f3f5f1" }}>
        <div style={{ background: t.surface || "#fff", border: `1px solid ${t.border || "#dce3dc"}`, borderRadius: radius, padding: 10 }}>
          <div className="h-2.5 w-3/4 rounded mb-2" style={{ background: t.text || "#273c36", opacity: 0.8 }}/>
          <div className="h-2 w-full rounded mb-1" style={{ background: t.text || "#273c36", opacity: 0.25 }}/>
          <div className="h-2 w-5/6 rounded mb-2" style={{ background: t.text || "#273c36", opacity: 0.25 }}/>
          <div className="h-6 w-20 rounded-full" style={{ background: t.accent || "#45665b" }}/>
        </div>
      </div>
    </div>);
}

function ThemesTab({ themes, activate, reload, flash, goToLicense }: {
    themes: ThemeListing[];
    activate: (slug: string) => Promise<void>;
    reload: () => Promise<void>;
    flash: (m: { type: "success" | "error"; text: string }) => void;
    goToLicense: () => void;
}) {
    const { t: tr } = useI18n();
    const fileRef = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);

    async function installPack(file: File) {
        setBusy(true);
        try {
            const text = await file.text();
            JSON.parse(text); // fail fast on malformed JSON before upload
            await api("/api/content/themes/packs", { method: "POST", body: JSON.stringify({ pack: text }) });
            flash({ type: "success", text: "Theme pack installed." });
            await reload();
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setBusy(false);
    }

    async function removePack(slug: string) {
        if (!confirm(`Remove theme pack "${slug}"?`))
            return;
        try {
            await api(`/api/content/themes/packs?slug=${encodeURIComponent(slug)}`, { method: "DELETE" });
            flash({ type: "success", text: "Theme pack removed." });
            await reload();
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
    }

    const groups: { title: string; source: ThemeListing["source"] }[] = [
        { title: "Built-in", source: "builtin" },
        { title: "Installed packs", source: "declarative" },
        { title: "Coded", source: "coded" },
    ];

    return (<div className="space-y-8">
      <div className="rm-admin-card p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-semibold text-rm-dark text-sm">{tr("Install a declarative theme pack")}</p>
          <p className="text-xs text-rm-muted mt-1">{tr("A pack is a single JSON document — colors, layout and home sections. Nothing executable is installed.")}</p>
        </div>
        <div className="flex gap-2">
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) installPack(f); e.target.value = ""; }}/>
          <button className="rm-btn rm-btn-secondary" onClick={() => fileRef.current?.click()} disabled={busy}>{tr("Choose JSON…")}</button>
        </div>
      </div>

      {groups.map((g) => {
        const list = themes.filter((t) => t.source === g.source);
        if (!list.length) return null;
        return (<section key={g.source}>
          <h2 className="text-xs font-semibold tracking-widest uppercase text-rm-muted mb-3">{tr(g.title)}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {list.map((t) => (<div key={t.slug} className="rm-admin-card overflow-hidden">
                <ThemeSwatch theme={t}/>
                <div className="p-4">
                  <div className="flex items-center justify-between mb-1">
                    <h3 className="font-semibold text-sm">{t.name}</h3>
                    <div className="flex items-center gap-1">
                      {t.active && <span className="rm-badge bg-green-100 text-green-700">{tr("Active")}</span>}
                      {t.license === "premium" && !t.unlocked && <span className="rm-badge bg-amber-100 text-amber-800">{tr("Locked")}</span>}
                    </div>
                  </div>
                  <p className="text-xs text-rm-muted mb-3">{t.description}</p>
                  <p className="text-[11px] text-rm-muted mb-3">v{t.version}{t.product ? ` · ${t.product}` : ""}</p>
                  <div className="flex flex-wrap gap-2">
                    {!t.active && t.unlocked && <button className="rm-btn rm-btn-primary" onClick={() => activate(t.slug)}>{tr("Activate")}</button>}
                    {!t.active && !t.unlocked && <button className="rm-btn rm-btn-secondary" onClick={goToLicense}>{tr("Needs a serial")}</button>}
                    {t.active && <a href="/" target="_blank" rel="noreferrer" className="rm-btn rm-btn-secondary">{tr("Live Preview")}</a>}
                    {t.source === "declarative" && <button className="rm-btn rm-btn-ghost" onClick={() => removePack(t.slug)}>{tr("Remove")}</button>}
                  </div>
                </div>
              </div>))}
          </div>
        </section>);
      })}
    </div>);
}

function InstallTab({ reload, flash }: {
    reload: () => Promise<void>;
    flash: (m: { type: "success" | "error"; text: string }) => void;
}) {
    const { t: tr } = useI18n();
    const [vendorBase, setVendorBase] = useState("");
    const [fingerprint, setFingerprint] = useState("");
    const [installs, setInstalls] = useState<any[]>([]);
    const [serial, setSerial] = useState("");
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<string>("");
    const [pendingT3, setPendingT3] = useState<{ serial: string; message: string } | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const [pendingUpload, setPendingUpload] = useState<{ file: File; kind: string; message: string } | null>(null);
    const [uploadWarnings, setUploadWarnings] = useState<ContractWarning[]>([]);
    const [uploadStack, setUploadStack] = useState<FrontendStackProfile | null>(null);
    const [fixPrompt, setFixPrompt] = useState<string | null>(null);
    const [activeFrontend, setActiveFrontend] = useState("");
    const [installedFrontends, setInstalledFrontends] = useState<{ slug: string; entry: string | null }[]>([]);

    async function loadVendor() {
        try {
            const data = await api<{ vendor_base: string; fingerprint: string; installs: any[] }>("/api/content/themes/vendor");
            setVendorBase(data.vendor_base);
            setFingerprint(data.fingerprint);
            setInstalls(data.installs || []);
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
    }

    async function loadFrontends() {
        try {
            const data = await api<{ active: string; installed: { slug: string; entry: string | null }[] }>("/api/content/themes/frontend");
            setActiveFrontend(data.active || "");
            setInstalledFrontends(data.installed || []);
        }
        catch { /* the front-end control is optional */ }
    }

    /** One click back to the built-in public site. */
    async function useBuiltinSite() {
        setBusy(true);
        try {
            await api<any>("/api/content/themes/frontend", { method: "POST", body: JSON.stringify({ slug: "" }) });
            setActiveFrontend("");
            flash({ type: "success", text: "The built-in site is serving your website again." });
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setBusy(false);
    }

    async function switchFrontend(slug: string) {
        setBusy(true);
        try {
            await api<any>("/api/content/themes/frontend", { method: "POST", body: JSON.stringify({ slug }) });
            setActiveFrontend(slug);
            flash({ type: "success", text: `Front-end "${slug}" is now serving your website.` });
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setBusy(false);
    }

    /** Permanently delete an inactive uploaded front-end from disk. */
    async function deleteFrontend(slug: string) {
        if (!confirm(`Delete front-end "${slug}"? This permanently removes its files and cannot be undone.`))
            return;
        setBusy(true);
        try {
            await api<any>(`/api/content/themes/frontend?slug=${encodeURIComponent(slug)}`, { method: "DELETE" });
            flash({ type: "success", text: `Front-end "${slug}" was deleted.` });
            await loadFrontends();
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setBusy(false);
    }
    useEffect(() => { loadVendor(); loadFrontends(); }, []);

    /** Copy text to the clipboard with a plain-HTTP fallback; never throws. */
    async function copyText(text: string, done: string) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                flash({ type: "success", text: done });
                return;
            }
            throw new Error("navigator.clipboard is unavailable");
        }
        catch (e: any) {
            // Insecure-context fallback (plain HTTP) via a temporary textarea.
            try {
                const ta = document.createElement("textarea");
                ta.value = text;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                document.body.appendChild(ta);
                ta.select();
                document.execCommand("copy");
                document.body.removeChild(ta);
                flash({ type: "success", text: done });
            }
            catch {
                flash({ type: "error", text: tr("The clipboard is unavailable in this browser. Ask for the integration guide and copy the prompt from the Public API Cheat Sheet section instead.") });
            }
        }
    }

    async function saveVendor() {
        setBusy(true);
        try {
            const res = await api<any>("/api/content/themes/vendor", { method: "POST", body: JSON.stringify({ vendor_base: vendorBase }) });
            flash({ type: "success", text: res.message || "Saved." });
            await loadVendor();
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setBusy(false);
    }

    async function redeem(confirmServerCode = false) {
        if (!serial.trim())
            return;
        setBusy(true);
        setPendingT3(null);
        setProgress(tr("Contacting the vendor…"));
        try {
            const res = await api<any>("/api/content/themes/install", {
                method: "POST",
                body: JSON.stringify({ serial, confirm_server_code: confirmServerCode }),
            });
            if (res?.needs_confirmation) {
                setPendingT3({ serial, message: res.message });
                setProgress("");
            }
            else {
                flash({ type: "success", text: res.message || "Installed." });
                setSerial("");
                setProgress("");
                await reload();
                await loadVendor();
                await loadFrontends();
            }
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
            setProgress("");
        }
        setBusy(false);
    }

    async function upload(overrideFile?: File, opts?: { confirmSourceBuild?: boolean; confirmServerCode?: boolean }) {
        const file = overrideFile || fileRef.current?.files?.[0];
        if (!file)
            return;
        setPendingUpload(null);
        setUploadWarnings([]);
        setUploadStack(null);
        setFixPrompt(null);
        setBusy(true);
        setProgress(opts?.confirmSourceBuild
            ? tr("Building & installing frontend… (this may take 1–2 minutes)")
            : tr("Uploading and verifying…"));
        try {
            const fd = new FormData();
            fd.append("file", file);
            if (opts?.confirmSourceBuild)
                fd.append("confirm_source_build", "true");
            if (opts?.confirmServerCode)
                fd.append("confirm_server_code", "true");
            const res = await apiFetch("/api/content/themes/upload", { method: "POST", body: fd, credentials: "same-origin" });
            const data: any = await res.json().catch(() => ({}));
            if (res.status === 422 && data?.code === "contract_mismatch") {
                const warnings: ContractWarning[] = Array.isArray(data.warnings) ? data.warnings : [];
                setPendingUpload(null);
                setUploadWarnings(warnings);
                setUploadStack(data?.stack || null);
                setFixPrompt(typeof data.fix_prompt === "string"
                    ? data.fix_prompt
                    : buildAiFixPrompt(warnings, data?.stack ? { stack: data.stack } : undefined));
                flash({ type: "error", text: "Installation was blocked due to a Public API contract mismatch — nothing was installed." });
            }
            else if (!res.ok)
                throw new Error(data?.message_key || data?.error || res.statusText);
            else if (data?.ok === false)
                throw new Error(data?.message || "Upload failed.");
            else if (data?.needs_confirmation) {
                const kind = data?.kind === "source_build" ? "source_build" : "server_code";
                setPendingUpload({ file, kind, message: data?.message || tr("This package needs confirmation before it can be installed.") });
                setUploadWarnings(Array.isArray(data?.warnings) ? data.warnings : []);
            }
            else {
                setPendingUpload(null);
                flash({ type: "success", text: data.message || "Installed." });
                setUploadWarnings(Array.isArray(data?.warnings) ? data.warnings : []);
                await reload();
                await loadVendor();
                await loadFrontends();
            }
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setProgress("");
        setBusy(false);
    }

    return (<div className="space-y-5 max-w-3xl">
      <div className="rm-admin-card p-5">
        <h3 className="font-semibold text-rm-dark text-sm mb-1">{tr("Install a frontend you bought")}</h3>
        <p className="text-xs text-rm-muted mb-3">
          {tr("Paste the serial from your purchase. The CMS downloads the frontend from the vendor, verifies every file, and installs it. Buying a frontend is optional — you can also use the built-in themes or build your own from the integration guide.")}
        </p>
        <label className="block text-xs text-rm-muted mb-1">{tr("Vendor address")}</label>
        <div className="flex flex-col sm:flex-row gap-2 mb-4">
          <input className="rm-input flex-1 font-mono text-xs" dir="ltr" placeholder="https://store.example.com" value={vendorBase} onChange={(e) => setVendorBase(e.target.value)}/>
          <button className="rm-btn rm-btn-secondary" onClick={saveVendor} disabled={busy}>{tr("Save address")}</button>
        </div>
        <p className="text-[11px] text-rm-muted mb-3">{tr("This site's identity")}: <code dir="ltr">{fingerprint || "…"}</code></p>

        <label className="block text-xs text-rm-muted mb-1">{tr("Serial")}</label>
        <div className="flex flex-col sm:flex-row gap-2">
          <input className="rm-input flex-1 font-mono text-xs" dir="ltr" placeholder="RM1.…" value={serial} onChange={(e) => setSerial(e.target.value)}/>
          <button className="rm-btn rm-btn-primary" onClick={() => redeem(false)} disabled={busy || !serial.trim()}>{tr("Install")}</button>
        </div>
        {progress && <p className="text-xs text-rm-muted mt-2">{progress}</p>}

        {pendingT3 && (<div className="mt-4 p-3 rounded border" style={{ background: "#fff7ed", borderColor: "#fdba74" }}>
            <p className="text-sm font-semibold mb-1">{tr("This package runs its own server")}</p>
            <p className="text-xs text-rm-muted mb-2">{pendingT3.message}</p>
            <button className="rm-btn rm-btn-primary" onClick={() => redeem(true)} disabled={busy}>{tr("I trust this vendor — install anyway")}</button>
          </div>)}
      </div>

      <div className="rm-admin-card p-5">
        <h3 className="font-semibold text-rm-dark text-sm mb-1">{tr("Install from a file")}</h3>
        <p className="text-xs text-rm-muted mb-3">{tr("Upload a Rayomand package ZIP, a static HTML/CSS/JS build, or a frontend source ZIP (React, Vue, Svelte, Astro, Next.js static export, etc.) — it is detected, built if needed, and installed automatically.")}</p>
        <div className="flex flex-col sm:flex-row gap-2">
          <input ref={fileRef} type="file" accept=".zip" className="rm-input flex-1 text-xs" onChange={() => setPendingUpload(null)}/>
          <button className="rm-btn rm-btn-secondary" onClick={() => upload()} disabled={busy}>{tr("Upload & install")}</button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button className="rm-btn rm-btn-secondary" onClick={() =>
            copyText(buildAiStarterPrompt(), tr("AI starter prompt copied — paste it into Google AI Studio, Lovable or Bolt."))
          } disabled={busy}>
            {tr("Copy AI starter prompt")}
          </button>
          <span className="text-[11px] text-rm-muted">{tr("No developer handy? Ask Google AI Studio, Lovable or Bolt to build the frontend ZIP from this prompt and upload the result above.")}</span>
        </div>
        {progress && <p className="text-xs text-rm-muted mt-2">{progress}</p>}
        {pendingUpload && (<div className="mt-4 p-3 rounded border" style={{ background: "#fff7ed", borderColor: "#fdba74" }}>
            <p className="text-sm font-semibold mb-1">
              {pendingUpload.kind === "source_build" ? tr("This ZIP contains source code") : tr("This package runs its own server")}
            </p>
            <p className="text-xs text-rm-muted mb-2">{tr(pendingUpload.message)}</p>
            <div className="flex flex-wrap gap-2">
              <button className="rm-btn rm-btn-primary" disabled={busy}
                onClick={() => upload(pendingUpload.file, pendingUpload.kind === "source_build" ? { confirmSourceBuild: true } : { confirmServerCode: true })}>
                {pendingUpload.kind === "source_build" ? tr("Build & install") : tr("Confirm & install")}
              </button>
              <button className="rm-btn rm-btn-ghost" disabled={busy} onClick={() => setPendingUpload(null)}>{tr("Cancel")}</button>
            </div>
          </div>)}
      </div>

      {uploadWarnings.length > 0 && (
        <div className="p-4 rounded border" style={{ background: "#fef2f2", borderColor: "#dc2626" }}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-red-800 mb-1">{tr("Installation blocked: Public API contract mismatch")}</p>
              <p className="text-xs text-red-700 mb-2 max-w-xl">{tr("Installation was stopped and nothing was installed. The frontend must be fixed before it can be installed. Copy the fix prompt and paste it into Google AI Studio, Lovable or Bolt together with your frontend source.")}</p>
            </div>
            <button className="rm-btn rm-btn-primary shrink-0" disabled={busy}
              onClick={() => copyText(fixPrompt || buildAiFixPrompt(uploadWarnings, uploadStack ? { stack: uploadStack } : undefined), tr("Fix prompt copied — paste it into Google AI Studio, Lovable or Bolt with your frontend source."))}>
              {tr("Copy fix prompt for AI")}
            </button>
          </div>
          <ul className="text-xs font-mono text-red-800 space-y-1 max-h-40 overflow-auto" dir="ltr">
            {uploadWarnings.map((w) => {
              const location = w.file
                ? (w.lines && w.lines.length > 1
                  ? `${w.file}: ${w.lines.join(", ")} (${w.count ?? w.lines.length}×)`
                  : (w.line ? `${w.file}:${w.line}` : w.file))
                : "";
              return (
                <li key={`${w.id}-${w.file || ""}-${w.summary}`}>{w.summary}{location ? ` — ${location}` : ""}</li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="rm-admin-card p-5">
        <h3 className="font-semibold text-rm-dark text-sm mb-1">{tr("What your visitors see")}</h3>
        <p className="text-xs text-rm-muted mb-3">
          {activeFrontend
            ? tr("A front-end you uploaded is serving your website. Visitors see it instead of the built-in site.")
            : tr("The built-in public site is serving your website. Upload a front-end package above, or activate a theme in the Themes tab.")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rm-badge bg-rm-surface text-rm-dark" dir="ltr">
            {activeFrontend ? `/frontends/${activeFrontend}/` : "built-in site"}
          </span>
          {activeFrontend && (
            <button className="rm-btn rm-btn-secondary" onClick={useBuiltinSite} disabled={busy}>
              {tr("Use the built-in site instead")}
            </button>
          )}
        </div>
        {installedFrontends.some((item) => item.slug !== activeFrontend) && (
          <div className="mt-4">
            <p className="text-xs text-rm-muted mb-2">{tr("Switch to another uploaded front-end:")}</p>
            <div className="flex flex-wrap gap-2">
              {installedFrontends.filter((item) => item.slug !== activeFrontend).map((item) => (
                <span key={item.slug} className="inline-flex items-center gap-1">
                  <button className="rm-btn rm-btn-secondary text-xs" onClick={() => switchFrontend(item.slug)} disabled={busy} dir="ltr">
                    {item.slug}
                  </button>
                  {/* Delete is only ever offered for inactive front-ends; the
                      active one (serving the site) is filtered out above. */}
                  <button className="rm-btn rm-btn-ghost text-xs" onClick={() => deleteFrontend(item.slug)} disabled={busy} title={tr("Delete this front-end permanently")}>
                    {tr("Delete")}
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="rm-admin-card">
        <div className="ry-card-heading text-rm-dark">{tr("Recent installs")}</div>
        {installs.length === 0 ? <div className="p-5 text-sm text-rm-muted">{tr("No frontends installed from a vendor yet.")}</div> : (
          <table className="rm-table">
            <thead><tr><th>{tr("Theme")}</th><th>{tr("Type")}</th><th>{tr("Status")}</th><th>{tr("Host")}</th><th>{tr("When")}</th></tr></thead>
            <tbody>
              {installs.map((l, i) => (<tr key={i}>
                  <td className="font-mono text-xs">{l.slug || "—"}</td>
                  <td className="text-xs">{l.install_class || "—"}</td>
                  <td className="text-xs">{l.status}</td>
                  <td className="text-xs" dir="ltr">{l.host || "—"}</td>
                  <td className="text-xs">{String(l.installed_at || "").slice(0, 19).replace("T", " ")}</td>
                </tr>))}
            </tbody>
          </table>
        )}
      </div>
    </div>);
}

function HeadlessTab({ engine, setEngine, flash }: {
    engine: string;
    setEngine: (v: string) => void;
    flash: (m: { type: "success" | "error"; text: string }) => void;
}) {
    const { t: tr } = useI18n();
    const [busy, setBusy] = useState(false);
    const options = [
        { id: "declarative", title: "Declarative (JSON)", body: "Themes are pure data. Edit tokens, layout and home sections in JSON; no build step." },
        { id: "coded", title: "Coded (developer)", body: "A React layout registered by slug. Full control for teams that ship custom components." },
        { id: "headless", title: "Headless frontend", body: "Serve content over the public JSON API and render the site in a separate app." },
    ];

    async function choose(id: string) {
        setBusy(true);
        try {
            await api("/api/content/themes/licenses", { method: "PATCH", body: JSON.stringify({ engine: id }) });
            setEngine(id);
            flash({ type: "success", text: "Engine updated." });
        }
        catch (e: any) {
            flash({ type: "error", text: e.message });
        }
        setBusy(false);
    }

    return (<div className="space-y-5 max-w-3xl">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {options.map((o) => (<button key={o.id} onClick={() => choose(o.id)} disabled={busy}
            className={`rm-admin-card p-5 text-start ${engine === o.id ? "ring-2" : ""}`}
            style={engine === o.id ? { borderColor: "var(--ry-primary)" } : undefined}>
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-semibold text-sm text-rm-dark">{tr(o.title)}</h3>
              {engine === o.id && <span className="rm-badge bg-green-100 text-green-700">{tr("In use")}</span>}
            </div>
            <p className="text-xs text-rm-muted leading-relaxed">{tr(o.body)}</p>
          </button>))}
      </div>

      <div className="rm-admin-card p-5">
        <h3 className="font-semibold text-rm-dark text-sm mb-2">{tr("Public content API")}</h3>
        <p className="text-xs text-rm-muted mb-3">{tr("A separate frontend reads published content and the active theme's tokens from these endpoints.")}</p>
        <ul className="text-xs font-mono space-y-1 text-rm-dark">
          <li>GET /api/public/posts?page=1&amp;perPage=10&amp;q=…</li>
          <li>GET /api/public/post/&#123;slug&#125;</li>
          <li>GET /api/public/categories</li>
        </ul>
        <p className="text-[11px] text-rm-muted mt-3">{tr("Responses include theme tokens so the client can match the active design.")}</p>
      </div>

      <div className="rm-admin-card p-5">
        <h3 className="font-semibold text-rm-dark text-sm mb-2">{tr("Buying a frontend is optional")}</h3>
        <p className="text-xs text-rm-muted mb-2">{tr("This CMS is fully usable without any purchase: pick a built-in theme, or build your own frontend from the public integration guide. A serial is only needed for a frontend you bought from a vendor storefront.")}</p>
        <p className="text-[11px] text-rm-muted">{tr("The CMS is a consumer of frontends — it never sells or hosts them.")}</p>
      </div>
    </div>);
}
