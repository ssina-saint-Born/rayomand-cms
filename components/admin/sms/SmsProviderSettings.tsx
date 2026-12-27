"use client";
import { useI18n } from "@/components/LanguageProvider";

// Type-only imports: the client bundle never loads lib/sms/config, but the
// draft is bound 1-to-1 to the server contract so a drift fails tsc.
import type { PublicSmsProviderConfig, SmsAuth, SmsMethod, SmsMultiRecipientMode, SmsPatternSupport, SmsProfilePreset, SmsProtocol, SmsProviderMode, SmsSuccessRule } from "@/lib/sms/config";
import type { RecipientFormat } from "@/lib/sms/phone";
import React, { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { Notice, Spinner } from "@/components/admin/ui";

interface ProviderPreset {
    profilePreset: SmsProfilePreset;
    label: string;
    description: string;
    protocol: SmsProtocol;
    method: SmsMethod;
    authType: SmsAuth["type"];
    fields: string[];
    defaultHeaders: Record<string, string>;
    defaultBodyTemplate: Record<string, any> | string;
    defaultEndpointUrl?: string;
    defaultSuccessRule?: SmsSuccessRule;
    defaultPatternSupport?: Partial<SmsPatternSupport>;
}

interface AuthDraft {
    type: SmsAuth["type"];
    username: string;
    password: string;
    token: string;
    headerName: string;
    prefix: string;
    paramName: string;
    value: string;
    usernameField: string;
    passwordField: string;
}

interface HeaderRow {
    name: string;
    value: string;
    secret: boolean;
    clear: boolean;
}

interface RuleDraft {
    type: SmsSuccessRule["type"];
    path: string;
    expected: string;
    text: string;
    tag: string;
    value: string;
}

interface PatternDraft {
    enabled: boolean;
    endpointUrl: string;
    templateIdField: string;
    paramsField: string;
    bodyTemplate: string;
    bodyTemplateIsObject: boolean;
    successRule: RuleDraft;
}

interface Draft {
    enabled: boolean;
    mode: SmsProviderMode;
    legacyGatewayId: string;
    profilePreset: SmsProfilePreset;
    protocol: SmsProtocol;
    method: SmsMethod;
    endpointUrl: string;
    patternEndpointUrl: string;
    allowInsecureHttp: boolean;
    defaultCountryCode: string;
    recipientFormat: RecipientFormat;
    multiRecipientMode: SmsMultiRecipientMode;
    sender: string;
    timeoutMs: number;
    auth: AuthDraft;
    headers: HeaderRow[];
    bodyTemplate: string;
    bodyTemplateIsObject: boolean;
    soapOperation: string;
    soapAction: string;
    patternSupport: PatternDraft;
    successRule: RuleDraft;
    clearSecrets: string[];
}

// The exact placeholder allowlist enforced by lib/sms/config.ts.
const PLACEHOLDER_CHIPS = ["{mobile}", "{mobiles}", "{message}", "{sender}", "{code}", "{template_id}", "{template_id_number}", "{vars_json}", "{vars_array}", "{username}", "{password}", "{api_key}"];

const RULE_TYPES: SmsSuccessRule["type"][] = ["http_2xx_only", "json_path_equals", "json_path_truthy", "json_path_non_empty", "text_contains", "xml_tag_equals", "numeric_gt"];

function ruleToDraft(r: SmsSuccessRule): RuleDraft {
    return {
        type: r.type,
        path: "path" in r ? String(r.path ?? "") : "",
        expected: "expected" in r ? String(r.expected) : "",
        text: r.type === "text_contains" ? r.text : "",
        tag: r.type === "xml_tag_equals" ? r.tag : "",
        value: r.type === "numeric_gt" ? String(r.value) : "",
    };
}

// json_path_equals accepts string|number|boolean; recover the typed shape from
// the text input so the saved rule matches the server union exactly.
function draftToRule(d: RuleDraft): SmsSuccessRule {
    if (d.type === "http_2xx_only")
        return { type: d.type };
    if (d.type === "json_path_equals")
        return { type: d.type, path: d.path.trim(), expected: d.expected === "true" ? true : d.expected === "false" ? false : d.expected !== "" && Number.isFinite(Number(d.expected)) ? Number(d.expected) : d.expected };
    if (d.type === "json_path_truthy")
        return { type: d.type, path: d.path.trim() };
    if (d.type === "json_path_non_empty")
        return { type: d.type, path: d.path.trim() };
    if (d.type === "text_contains")
        return { type: d.type, text: d.text };
    if (d.type === "xml_tag_equals")
        return { type: d.type, tag: d.tag.trim(), expected: d.expected };
    return { type: "numeric_gt", ...(d.path.trim() ? { path: d.path.trim() } : {}), value: Number(d.value) };
}

function draftFromConfig(c: PublicSmsProviderConfig): Draft {
    const a = c.auth;
    return {
        enabled: c.enabled,
        mode: c.mode,
        legacyGatewayId: c.legacyGatewayId,
        profilePreset: c.profilePreset,
        protocol: c.protocol,
        method: c.method,
        endpointUrl: c.endpointUrl,
        patternEndpointUrl: c.patternEndpointUrl,
        allowInsecureHttp: c.allowInsecureHttp,
        defaultCountryCode: c.defaultCountryCode,
        recipientFormat: c.recipientFormat,
        multiRecipientMode: c.multiRecipientMode,
        sender: c.sender,
        timeoutMs: c.timeoutMs,
        auth: {
            type: a.type,
            username: a.username ?? "",
            // Secrets never arrive from the server; blank inputs preserve them.
            password: "",
            token: "",
            headerName: a.headerName ?? "X-API-Key",
            prefix: a.prefix ?? "",
            paramName: a.paramName ?? "api_key",
            value: "",
            usernameField: a.usernameField ?? "username",
            passwordField: a.passwordField ?? "password",
        },
        headers: Object.entries(c.headers).map(([name, value]) => ({ name, value, secret: c.secret_headers.includes(name), clear: false })),
        bodyTemplate: typeof c.bodyTemplate === "string" ? c.bodyTemplate : JSON.stringify(c.bodyTemplate, null, 2),
        bodyTemplateIsObject: typeof c.bodyTemplate !== "string",
        soapOperation: c.soapOperation,
        soapAction: c.soapAction,
        patternSupport: {
            enabled: c.patternSupport.enabled,
            endpointUrl: c.patternSupport.endpointUrl ?? "",
            templateIdField: c.patternSupport.templateIdField ?? "template_id",
            paramsField: c.patternSupport.paramsField ?? "vars_json",
            bodyTemplate: c.patternSupport.bodyTemplate === undefined ? "" : typeof c.patternSupport.bodyTemplate === "string" ? c.patternSupport.bodyTemplate : JSON.stringify(c.patternSupport.bodyTemplate, null, 2),
            bodyTemplateIsObject: c.patternSupport.bodyTemplate !== undefined && typeof c.patternSupport.bodyTemplate !== "string",
            successRule: ruleToDraft(c.patternSupport.successRule ?? c.successRule),
        },
        successRule: ruleToDraft(c.successRule),
        clearSecrets: [],
    };
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    const { t: tr } = useI18n();
    return (
        <label className="block text-sm">
            <span className="font-medium text-rm-dark">{tr(label)}</span>
            {children}
            {hint && <span className="block text-xs text-rm-muted mt-1">{tr(hint)}</span>}
        </label>
    );
}

export default function SmsProviderSettings() {
    const { t: tr } = useI18n();
    const [config, setConfig] = useState<PublicSmsProviderConfig | null>(null);
    const [presets, setPresets] = useState<ProviderPreset[]>([]);
    const [gateways, setGateways] = useState<{ id: string; name: string }[]>([]);
    const [configured, setConfigured] = useState(false);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [msg, setMsg] = useState("");
    const [busy, setBusy] = useState(false);
    const [test, setTest] = useState({ to: "", message: "" });
    const [testBusy, setTestBusy] = useState(false);
    const [testResult, setTestResult] = useState<{ ok: boolean; statusCode: number; providerMessageId: string | null; error?: string } | null>(null);
    const bodyRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        (async () => {
            try {
                const res = await api<{ config: PublicSmsProviderConfig; presets: ProviderPreset[]; gateways?: { id: string; name: string }[]; configured: boolean }>("/api/sms/provider");
                setConfig(res.config);
                setPresets(res.presets);
                setGateways(res.gateways || []);
                setConfigured(res.configured);
                setDraft(draftFromConfig(res.config));
            }
            catch (e: any) {
                // A 500 here is typically the GATEWAY_SECRET_KEY decryption
                // failure; the server message explains it, so surface it raw.
                setLoadError(e.message);
            }
        })();
    }, []);

    if (loadError)
        return (<div className="max-w-4xl space-y-4">
            <h1 className="text-[23px] text-rm-dark">{tr("Unified SMS Provider")}</h1>
            <Notice type="error">{tr(loadError)}</Notice>
        </div>);
    if (!draft || !config)
        return <Spinner label={tr("Loading SMS provider settings…")}/>;

    const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => d ? { ...d, [key]: value } : d);
    const setAuth = (patch: Partial<AuthDraft>) => setDraft((d) => d ? { ...d, auth: { ...d.auth, ...patch } } : d);
    const setPattern = (patch: Partial<PatternDraft>) => setDraft((d) => d ? { ...d, patternSupport: { ...d.patternSupport, ...patch } } : d);
    const setPatternRule = (patch: Partial<RuleDraft>) => setDraft((d) => d ? { ...d, patternSupport: { ...d.patternSupport, successRule: { ...d.patternSupport.successRule, ...patch } } } : d);
    const setRule = (patch: Partial<RuleDraft>) => setDraft((d) => d ? { ...d, successRule: { ...d.successRule, ...patch } } : d);

    // query_string forces GET, soap_xml forces POST, and GET is only legal
    // with query_string — mirror the server rules as the operator types.
    function changeProtocol(protocol: SmsProtocol) {
        setDraft((d) => d ? {
            ...d,
            protocol,
            method: protocol === "query_string" ? "GET" : protocol === "soap_xml" ? "POST" : d.method === "GET" ? "POST" : d.method,
        } : d);
    }

    // Applying a preset rewrites protocol/method/auth type and the default
    // headers/body template, but keeps the operator's endpoint URLs, stored
    // auth secrets and custom secret headers untouched.
    function applyPreset(p: ProviderPreset) {
        setDraft((d) => {
            if (!d)
                return d;
            const presetNames = new Set(Object.keys(p.defaultHeaders).map((n) => n.toLowerCase()));
            const merged: HeaderRow[] = d.headers
                .filter((r) => {
                    if (r.clear)
                        return false;
                    const lower = r.name.trim().toLowerCase();
                    // Non-secret protocol defaults are replaced by the preset's
                    // own defaults (e.g. Content-Type for XML vs form vs JSON).
                    if (!r.secret && presetNames.has(lower))
                        return false;
                    return true;
                })
                .map((r) => ({ ...r, clear: false }));
            for (const [name, value] of Object.entries(p.defaultHeaders)) {
                const existing = merged.find((r) => r.name.toLowerCase() === name.toLowerCase());
                if (existing) {
                    if (existing.secret)
                        continue;
                    existing.value = value;
                    existing.clear = false;
                }
                else {
                    merged.push({ name, value, secret: false, clear: false });
                }
            }
            const staleClears = new Set(Array.from(presetNames).map((n) => "header:" + n));
            const dp = p.defaultPatternSupport;
            const patternSupport: PatternDraft = dp ? {
                enabled: dp.enabled ?? d.patternSupport.enabled,
                endpointUrl: dp.endpointUrl ?? d.patternSupport.endpointUrl,
                templateIdField: dp.templateIdField ?? d.patternSupport.templateIdField,
                paramsField: dp.paramsField ?? d.patternSupport.paramsField,
                bodyTemplate: dp.bodyTemplate !== undefined
                    ? (typeof dp.bodyTemplate === "string" ? dp.bodyTemplate : JSON.stringify(dp.bodyTemplate, null, 2))
                    : d.patternSupport.bodyTemplate,
                bodyTemplateIsObject: dp.bodyTemplate !== undefined ? typeof dp.bodyTemplate !== "string" : d.patternSupport.bodyTemplateIsObject,
                successRule: dp.successRule ? ruleToDraft(dp.successRule) : d.patternSupport.successRule,
            } : d.patternSupport;
            return {
                ...d,
                profilePreset: p.profilePreset,
                protocol: p.protocol,
                method: p.method,
                auth: { ...d.auth, type: p.authType },
                headers: merged,
                clearSecrets: d.clearSecrets.filter((c) => !staleClears.has(c)),
                endpointUrl: p.defaultEndpointUrl ?? d.endpointUrl,
                successRule: p.defaultSuccessRule ? ruleToDraft(p.defaultSuccessRule) : d.successRule,
                bodyTemplate: typeof p.defaultBodyTemplate === "string" ? p.defaultBodyTemplate : JSON.stringify(p.defaultBodyTemplate, null, 2),
                bodyTemplateIsObject: typeof p.defaultBodyTemplate !== "string",
                patternSupport,
            };
        });
    }

    function insertPlaceholder(ph: string) {
        const el = bodyRef.current;
        if (!el || !draft)
            return;
        const start = el.selectionStart ?? draft.bodyTemplate.length;
        const end = el.selectionEnd ?? start;
        const next = draft.bodyTemplate.slice(0, start) + ph + draft.bodyTemplate.slice(end);
        setDraft((d) => d ? { ...d, bodyTemplate: next } : d);
        requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(start + ph.length, start + ph.length);
        });
    }

    function buildPayload(): Record<string, any> {
        const d = draft!;
        const auth: Record<string, any> = { type: d.auth.type };
        if (d.auth.type === "bearer_token")
            auth.token = d.auth.token;
        if (d.auth.type === "basic_auth") {
            auth.username = d.auth.username;
            auth.password = d.auth.password;
        }
        if (d.auth.type === "api_key_header") {
            auth.headerName = d.auth.headerName;
            auth.value = d.auth.value;
            auth.prefix = d.auth.prefix;
        }
        if (d.auth.type === "query_param") {
            auth.paramName = d.auth.paramName;
            auth.value = d.auth.value;
        }
        if (d.auth.type === "body_fields") {
            auth.usernameField = d.auth.usernameField;
            auth.username = d.auth.username;
            auth.passwordField = d.auth.passwordField;
            auth.password = d.auth.password;
        }
        const headers: Record<string, string> = {};
        const clearSecrets = [...d.clearSecrets];
        for (const row of d.headers) {
            const name = row.name.trim();
            if (!name)
                continue;
            if (row.clear) {
                clearSecrets.push("header:" + name.toLowerCase());
                continue;
            }
            // Blank/"***" secret values are preserve markers for the server.
            headers[name] = row.value;
        }
        const bodyTemplate = d.bodyTemplateIsObject ? JSON.parse(d.bodyTemplate) : d.bodyTemplate;
        return {
            enabled: d.enabled,
            mode: d.mode,
            legacyGatewayId: d.legacyGatewayId,
            profilePreset: d.profilePreset,
            protocol: d.protocol,
            method: d.method,
            endpointUrl: d.endpointUrl,
            patternEndpointUrl: d.patternEndpointUrl,
            allowInsecureHttp: d.allowInsecureHttp,
            defaultCountryCode: d.defaultCountryCode,
            recipientFormat: d.recipientFormat,
            multiRecipientMode: d.multiRecipientMode,
            sender: d.sender,
            timeoutMs: d.timeoutMs,
            auth,
            headers,
            bodyTemplate,
            soapOperation: d.soapOperation,
            soapAction: d.soapAction,
            patternSupport: {
                enabled: d.patternSupport.enabled,
                ...(d.patternSupport.endpointUrl.trim() ? { endpointUrl: d.patternSupport.endpointUrl.trim() } : {}),
                templateIdField: d.patternSupport.templateIdField,
                paramsField: d.patternSupport.paramsField,
                ...(d.patternSupport.bodyTemplate.trim()
                    ? { bodyTemplate: d.patternSupport.bodyTemplateIsObject ? JSON.parse(d.patternSupport.bodyTemplate) : d.patternSupport.bodyTemplate }
                    : {}),
                successRule: draftToRule(d.patternSupport.successRule),
            },
            successRule: draftToRule(d.successRule),
            clearSecrets,
        };
    }

    async function save() {
        setBusy(true);
        setError("");
        setMsg("");
        try {
            const payload = buildPayload();
            const res = await api<{ config: PublicSmsProviderConfig; configured: boolean }>("/api/sms/provider", { method: "PUT", body: JSON.stringify(payload) });
            setConfig(res.config);
            setConfigured(res.configured);
            setDraft(draftFromConfig(res.config));
            setMsg(tr("Settings saved."));
        }
        catch (e: any) {
            setError(e.message === "Unexpected token" ? tr("The body template is not valid JSON.") : tr(e.message));
        }
        setBusy(false);
    }

    async function runTest() {
        setTestBusy(true);
        setTestResult(null);
        setError("");
        try {
            const res = await api<{ ok: boolean; statusCode: number; providerMessageId: string | null; error?: string }>("/api/sms/provider", {
                method: "POST",
                body: JSON.stringify({ action: "test_send", to: test.to, ...(test.message.trim() ? { message: test.message.trim() } : {}) }),
            });
            setTestResult(res);
        }
        catch (e: any) {
            setError(tr(e.message));
        }
        setTestBusy(false);
    }

    const inputCls = "rm-input mt-1 w-full";
    const a = draft.auth;
    const hasToken = config.auth.has_token;
    const hasPassword = config.auth.has_password;
    const hasValue = config.auth.has_value;
    const hasApiKey = config.auth.has_api_key;
    const hasQueryValue = config.has_query_value;
    const legacyCredKind = a.type === "api_key_header" ? "api_key_header" : a.type === "none" ? "none" : "basic_auth";

    return (<div className="max-w-4xl space-y-4">
      <div>
        <h1 className="text-[23px] text-rm-dark">{tr("Unified SMS Provider")}</h1>
        <p className="text-sm text-rm-muted mt-1">{tr("One gateway for OTP, SMS Hub and Commerce sends. Stored secrets are encrypted and never returned to the browser.")}</p>
      </div>

      {!configured && <Notice type="warning">{tr("The provider is not fully configured yet. Complete the required fields and save before running a test send.")}</Notice>}
      <Notice type="info">{tr("Status:")}&nbsp;<strong>{draft.enabled ? tr("Enabled") : tr("Disabled")}</strong>{" · "}{configured ? tr("Configured") : tr("Not configured")}</Notice>
      {draft.mode === "protocol" && draft.profilePreset === "custom" && (
        <Notice type="info">
          {tr("Custom provider placeholders:")}{" "}
          <code dir="ltr">{PLACEHOLDER_CHIPS.join(", ")}</code>
        </Notice>
      )}
      {error && <Notice type="error">{error}</Notice>}
      {msg && <Notice type="success">{msg}</Notice>}

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("General")}</h2>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => set("enabled", e.target.checked)}/>
          {tr("Enable the unified SMS provider")}
        </label>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field
            label={tr("SMS provider mode")}
            hint={draft.mode === "legacy_bridge"
              ? tr("Built-in gateway mode: sends through one of the built-in Iranian gateways listed equally in the Gateway dropdown (KaveNegar, MeliPayamak, MaxSMS, IranPayamak, PanelChi, pwsms, smsir, smsir-new, …).")
              : tr("Generic protocol / custom provider mode: for international or unlisted providers — choose a neutral protocol preset (bearer JSON, API-key header, form, query GET, SOAP) or configure the endpoint, auth, body template, pattern support and success rule manually.")}
          >
            <select className={inputCls} value={draft.mode} onChange={(e) => set("mode", e.target.value as SmsProviderMode)}>
              <option value="protocol">{tr("Generic protocol / custom provider (international or unlisted)")}</option>
              <option value="legacy_bridge">{tr("Built-in gateway provider (Iranian gateways)")}</option>
            </select>
          </Field>
          {draft.mode === "legacy_bridge" && (
            <Field label={tr("Built-in gateway")} hint={tr("All built-in gateways from the registry are listed equally here. The unified gateway is excluded to prevent recursion.")}>
              <select className={inputCls} value={draft.legacyGatewayId} onChange={(e) => set("legacyGatewayId", e.target.value)}>
                <option value="">{tr("Select a built-in gateway…")}</option>
                {draft.legacyGatewayId && !gateways.some((g) => g.id === draft.legacyGatewayId) && (
                  <option value={draft.legacyGatewayId}>{draft.legacyGatewayId}</option>
                )}
                {gateways.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.id})</option>)}
              </select>
            </Field>
          )}
          <Field label={tr("Default country code")} hint={tr("E.164 country code used to normalize local numbers, e.g. +98.")}>
            <input className={inputCls} dir="ltr" placeholder="+98" value={draft.defaultCountryCode} onChange={(e) => set("defaultCountryCode", e.target.value)}/>
          </Field>
          <Field label={tr("Recipient format")} hint={tr("How the recipient number is rendered when it leaves this server.")}>
            <select className={inputCls} value={draft.recipientFormat} onChange={(e) => set("recipientFormat", e.target.value as RecipientFormat)}>
              <option value="e164_plus">{tr("+98… (E.164 with +)")}</option>
              <option value="e164_digits">{tr("98… (E.164 digits)")}</option>
              <option value="double_zero">{tr("0098…")}</option>
              <option value="local_zero">{tr("09… (local)")}</option>
            </select>
          </Field>
          <Field label={tr("Multiple recipients")} hint={tr("How several recipients travel in one request.")}>
            <select className={inputCls} value={draft.multiRecipientMode} onChange={(e) => set("multiRecipientMode", e.target.value as SmsMultiRecipientMode)}>
              <option value="single_per_request">{tr("One request per recipient")}</option>
              <option value="array">{tr("JSON array")}</option>
              <option value="comma_separated">{tr("Comma-separated")}</option>
            </select>
          </Field>
          <Field label={tr("Sender")} hint={tr("Sender number or line shown to the recipient (max 64 characters).")}>
            <input className={inputCls} dir="ltr" maxLength={64} value={draft.sender} onChange={(e) => set("sender", e.target.value)}/>
          </Field>
          <Field label={tr("Timeout (ms)")} hint={tr("Between 1000 and 20000 milliseconds.")}>
            <input className={inputCls} type="number" min={1000} max={20000} step={500} value={draft.timeoutMs} onChange={(e) => set("timeoutMs", Number(e.target.value))}/>
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input type="checkbox" className="mt-1" checked={draft.allowInsecureHttp} onChange={(e) => set("allowInsecureHttp", e.target.checked)}/>
          <span>
            {tr("Allow insecure http:// endpoints")}
            <span className="block text-xs text-rm-yellow mt-0.5">{tr("Warning: http:// sends credentials and message content unencrypted. Only use it for local or allowlisted test gateways.")}</span>
          </span>
        </label>
      </div>

      {draft.mode === "legacy_bridge" && (
        <div className="rm-admin-card p-5 space-y-4">
          <h2 className="font-semibold text-sm text-rm-dark">{tr("Built-in gateway credentials")}</h2>
          <p className="text-xs text-rm-muted">{tr("Stored encrypted in the SMS provider configuration and passed directly to the selected built-in gateway. Leave a stored secret blank to keep it.")}</p>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={tr("Credential type")}>
              <select className={inputCls} value={legacyCredKind} onChange={(e) => setAuth({ type: e.target.value as SmsAuth["type"] })}>
                <option value="none">{tr("None (use legacy gateway settings)")}</option>
                <option value="basic_auth">{tr("Username and password")}</option>
                <option value="api_key_header">{tr("API key")}</option>
              </select>
            </Field>
            {legacyCredKind === "api_key_header" ? (
              <Field label={tr("API key")} hint={hasApiKey ? tr("A key is stored. Leave blank to keep it.") : tr("Stored encrypted; never returned to the browser.")}>
                <input className={inputCls} dir="ltr" type="password" autoComplete="new-password" placeholder={hasApiKey ? "••••••••" : ""} value={a.value} onChange={(e) => setAuth({ ...(a.type === "api_key_header" ? {} : { type: "api_key_header" }), value: e.target.value })}/>
                {hasApiKey && <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer"><input type="checkbox" checked={draft.clearSecrets.includes("api_key")} onChange={(e) => setDraft((d) => d ? { ...d, clearSecrets: e.target.checked ? [...d.clearSecrets, "api_key"] : d.clearSecrets.filter((x) => x !== "api_key") } : d)}/>{tr("Clear the stored key on save")}</label>}
              </Field>
            ) : legacyCredKind === "basic_auth" ? (<>
              <Field label={tr("Username / API Key")} hint={tr("Most Iranian gateways use the panel username or API key here.")}>
                <input className={inputCls} dir="ltr" autoComplete="off" value={a.username} onChange={(e) => setAuth({ ...(a.type === "basic_auth" || a.type === "body_fields" ? {} : { type: "basic_auth" }), username: e.target.value })}/>
              </Field>
              <Field label={tr("Password")} hint={hasPassword ? tr("A password is stored. Leave blank to keep it.") : tr("Optional for gateways that only use a username / API key.")}>
                <input className={inputCls} dir="ltr" type="password" autoComplete="new-password" placeholder={hasPassword ? "••••••••" : ""} value={a.password} onChange={(e) => setAuth({ ...(a.type === "basic_auth" || a.type === "body_fields" ? {} : { type: "basic_auth" }), password: e.target.value })}/>
                {hasPassword && <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer"><input type="checkbox" checked={draft.clearSecrets.includes("password")} onChange={(e) => setDraft((d) => d ? { ...d, clearSecrets: e.target.checked ? [...d.clearSecrets, "password"] : d.clearSecrets.filter((x) => x !== "password") } : d)}/>{tr("Clear the stored password on save")}</label>}
              </Field>
            </>) : (
              <p className="text-xs text-rm-muted self-end pb-2">{tr("No SMS Center credentials are sent; the gateway falls back to its legacy stored credentials.")}</p>
            )}
          </div>
          <p className="text-xs text-rm-muted">{tr("The Sender field in the General card above is passed directly to the selected built-in gateway.")}</p>
        </div>
      )}

      {draft.mode === "protocol" && (<>
      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Protocol presets")}</h2>
        <p className="text-xs text-rm-muted">{tr("Applying a preset sets the protocol, method, auth type and default headers/body template. Your endpoint URLs and stored secrets are kept.")}</p>
        <div className="grid sm:grid-cols-2 gap-2">
          {presets.map((p) => (
            <button key={p.profilePreset} type="button" onClick={() => applyPreset(p)} aria-pressed={draft.profilePreset === p.profilePreset}
              className={`text-start rounded border p-3 text-sm ${draft.profilePreset === p.profilePreset ? "border-rm-blue bg-blue-50" : "border-rm-border hover:border-rm-blue"}`}>
              <span className="block font-semibold text-rm-dark">{tr(p.label)}</span>
              <span className="block text-xs text-rm-muted mt-1">{tr(p.description)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Protocol")}</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label={tr("Protocol")}>
            <select className={inputCls} value={draft.protocol} onChange={(e) => changeProtocol(e.target.value as SmsProtocol)}>
              <option value="rest_json">{tr("REST JSON")}</option>
              <option value="form_urlencoded">{tr("Form urlencoded")}</option>
              <option value="query_string">{tr("Query string (GET only)")}</option>
              <option value="soap_xml">{tr("SOAP 1.1 XML")}</option>
            </select>
          </Field>
          <Field label={tr("HTTP method")} hint={draft.protocol === "query_string" ? tr("Forced to GET by the query_string protocol.") : draft.protocol === "soap_xml" ? tr("Forced to POST by the SOAP protocol.") : undefined}>
            <select className={inputCls} value={draft.method} disabled={draft.protocol === "query_string" || draft.protocol === "soap_xml"} onChange={(e) => set("method", e.target.value as SmsMethod)}>
              <option value="POST">{tr("POST")}</option>
              <option value="GET">{tr("GET")}</option>
              <option value="PUT">{tr("PUT")}</option>
            </select>
          </Field>
          <Field label={tr("Endpoint URL")} hint={tr("https:// is required unless insecure http is allowed above.")}>
            <input className={inputCls} dir="ltr" type="url" value={draft.endpointUrl} onChange={(e) => set("endpointUrl", e.target.value)}/>
          </Field>
          <Field label={tr("Pattern endpoint URL")} hint={tr("Optional separate endpoint for pattern/template sends.")}>
            <input className={inputCls} dir="ltr" type="url" value={draft.patternEndpointUrl} onChange={(e) => set("patternEndpointUrl", e.target.value)}/>
          </Field>
        </div>
        {draft.protocol === "soap_xml" && (
          <div className="grid sm:grid-cols-2 gap-3 border-t border-rm-border pt-4">
            <Field label="SOAP operation" hint={tr("XML tag name of the SOAP body operation.")}>
              <input className={inputCls} dir="ltr" value={draft.soapOperation} onChange={(e) => set("soapOperation", e.target.value)}/>
            </Field>
            <Field label="SOAPAction" hint={tr("Optional SOAPAction header value (max 500 characters).")}>
              <input className={inputCls} dir="ltr" maxLength={500} value={draft.soapAction} onChange={(e) => set("soapAction", e.target.value)}/>
            </Field>
          </div>
        )}
      </div>

      <div className="rm-admin-card p-5 space-y-4">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Authentication")}</h2>
        <Field label={tr("Auth type")}>
          <select className={inputCls} value={a.type} onChange={(e) => setAuth({ type: e.target.value as SmsAuth["type"] })}>
            <option value="none">{tr("None")}</option>
            <option value="bearer_token">{tr("Bearer token")}</option>
            <option value="basic_auth">{tr("HTTP Basic (username/password)")}</option>
            <option value="api_key_header">{tr("API key header")}</option>
            <option value="query_param">{tr("Query parameter")}</option>
            <option value="body_fields">{tr("Username/password body fields")}</option>
          </select>
        </Field>
        {a.type === "bearer_token" && (
          <Field label={tr("Bearer token")} hint={hasToken ? tr("A token is stored. Leave blank to keep it.") : tr("Stored encrypted; never returned to the browser.")}>
            <input className={inputCls} dir="ltr" type="password" autoComplete="new-password" placeholder={hasToken ? "••••••••" : ""} value={a.token} onChange={(e) => setAuth({ token: e.target.value })}/>
            {hasToken && <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer"><input type="checkbox" checked={draft.clearSecrets.includes("bearer_token")} onChange={(e) => setDraft((d) => d ? { ...d, clearSecrets: e.target.checked ? [...d.clearSecrets, "bearer_token"] : d.clearSecrets.filter((x) => x !== "bearer_token") } : d)}/>{tr("Clear the stored token on save")}</label>}
          </Field>
        )}
        {(a.type === "basic_auth" || a.type === "body_fields") && (
          <div className="grid sm:grid-cols-2 gap-3">
            {a.type === "basic_auth" ? (
              <Field label={tr("Username / SID")}><input className={inputCls} dir="ltr" value={a.username} onChange={(e) => setAuth({ username: e.target.value })}/></Field>
            ) : (<>
              <Field label={tr("Username field name")}><input className={inputCls} dir="ltr" value={a.usernameField} onChange={(e) => setAuth({ usernameField: e.target.value })}/></Field>
              <Field label={tr("Username")}><input className={inputCls} dir="ltr" value={a.username} onChange={(e) => setAuth({ username: e.target.value })}/></Field>
              <Field label={tr("Password field name")}><input className={inputCls} dir="ltr" value={a.passwordField} onChange={(e) => setAuth({ passwordField: e.target.value })}/></Field>
            </>)}
            <Field label={tr("Password")} hint={hasPassword ? tr("A password is stored. Leave blank to keep it.") : undefined}>
              <input className={inputCls} dir="ltr" type="password" autoComplete="new-password" placeholder={hasPassword ? "••••••••" : ""} value={a.password} onChange={(e) => setAuth({ password: e.target.value })}/>
              {hasPassword && <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer"><input type="checkbox" checked={draft.clearSecrets.includes("password")} onChange={(e) => setDraft((d) => d ? { ...d, clearSecrets: e.target.checked ? [...d.clearSecrets, "password"] : d.clearSecrets.filter((x) => x !== "password") } : d)}/>{tr("Clear the stored password on save")}</label>}
            </Field>
          </div>
        )}
        {a.type === "api_key_header" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={tr("Header name")}><input className={inputCls} dir="ltr" value={a.headerName} onChange={(e) => setAuth({ headerName: e.target.value })}/></Field>
            <Field label={tr("Prefix")} hint={tr("Optional literal prefix placed before the key.")}><input className={inputCls} dir="ltr" value={a.prefix} onChange={(e) => setAuth({ prefix: e.target.value })}/></Field>
            <Field label={tr("API key value")} hint={hasApiKey ? tr("A key is stored. Leave blank to keep it.") : undefined}>
              <input className={inputCls} dir="ltr" type="password" autoComplete="new-password" placeholder={hasApiKey ? "••••••••" : ""} value={a.value} onChange={(e) => setAuth({ value: e.target.value })}/>
              {hasApiKey && <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer"><input type="checkbox" checked={draft.clearSecrets.includes("api_key")} onChange={(e) => setDraft((d) => d ? { ...d, clearSecrets: e.target.checked ? [...d.clearSecrets, "api_key"] : d.clearSecrets.filter((x) => x !== "api_key") } : d)}/>{tr("Clear the stored key on save")}</label>}
            </Field>
          </div>
        )}
        {a.type === "query_param" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={tr("Parameter name")}><input className={inputCls} dir="ltr" value={a.paramName} onChange={(e) => setAuth({ paramName: e.target.value })}/></Field>
            <Field label={tr("Parameter value")} hint={hasQueryValue ? tr("A value is stored. Leave blank to keep it.") : undefined}>
              <input className={inputCls} dir="ltr" type="password" autoComplete="new-password" placeholder={hasQueryValue ? "••••••••" : ""} value={a.value} onChange={(e) => setAuth({ value: e.target.value })}/>
              {hasQueryValue && <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer"><input type="checkbox" checked={draft.clearSecrets.includes("query_value")} onChange={(e) => setDraft((d) => d ? { ...d, clearSecrets: e.target.checked ? [...d.clearSecrets, "query_value"] : d.clearSecrets.filter((x) => x !== "query_value") } : d)}/>{tr("Clear the stored value on save")}</label>}
            </Field>
          </div>
        )}
      </div>

      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Custom headers")}</h2>
        <p className="text-xs text-rm-muted">{tr("Up to 30 headers. Content-Type and Accept are shown verbatim; every other header value is stored as a secret and shown as ***.")}</p>
        <p className="text-xs text-rm-muted">{tr("Secret header names are locked. To replace one, remove the row and add a new header with the real value.")}</p>
        {draft.headers.map((row, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <input className="rm-input !w-44" dir="ltr" placeholder={tr("Header")} disabled={row.secret} title={row.secret ? tr("Secret header names are locked; remove and re-add to rename.") : undefined} value={row.name} onChange={(e) => setDraft((d) => d ? { ...d, headers: d.headers.map((r, j) => j === i ? { ...r, name: e.target.value } : r) } : d)}/>
            <input className="rm-input flex-1 min-w-[10rem]" dir="ltr" type={row.secret ? "password" : "text"} readOnly={row.secret && !row.clear} disabled={row.clear} placeholder={row.secret && !row.clear ? "***" : ""} value={row.clear ? "" : row.value} onChange={(e) => setDraft((d) => d ? { ...d, headers: d.headers.map((r, j) => j === i ? { ...r, value: e.target.value, clear: e.target.value ? false : r.clear } : r) } : d)}/>
            {row.secret && (
              <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                <input type="checkbox" checked={row.clear} onChange={(e) => setDraft((d) => d ? { ...d, headers: d.headers.map((r, j) => j === i ? { ...r, clear: e.target.checked } : r) } : d)}/>
                {tr("Clear")}
              </label>
            )}
            <button type="button" className="rm-btn rm-btn-ghost text-xs" onClick={() => setDraft((d) => d ? { ...d, headers: d.headers.filter((_, j) => j !== i) } : d)}>{tr("Remove")}</button>
          </div>
        ))}
        <button type="button" className="rm-btn rm-btn-secondary text-xs" disabled={draft.headers.length >= 30} onClick={() => setDraft((d) => d ? { ...d, headers: [...d.headers, { name: "", value: "", secret: false, clear: false }] } : d)}>{tr("Add header")}</button>
      </div>

      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Request body template")}</h2>
        <p className="text-xs text-rm-muted">{tr("Click a placeholder to insert it. Only the listed placeholders are allowed.")}</p>
        <div className="flex flex-wrap gap-1.5">
          {PLACEHOLDER_CHIPS.map((ph) => (
            <button key={ph} type="button" onClick={() => insertPlaceholder(ph)} className="rounded bg-rm-gray px-2 py-1 text-xs font-mono text-rm-dark hover:bg-blue-50" dir="ltr">{ph}</button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={draft.bodyTemplateIsObject} onChange={(e) => set("bodyTemplateIsObject", e.target.checked)}/>
          {tr("Treat the template as a JSON object")}
        </label>
        <textarea ref={bodyRef} className="rm-input font-mono text-xs min-h-[140px]" dir="ltr" spellCheck={false} value={draft.bodyTemplate} onChange={(e) => set("bodyTemplate", e.target.value)}/>
      </div>

      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Pattern support")}</h2>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={draft.patternSupport.enabled} onChange={(e) => setPattern({ enabled: e.target.checked })}/>
          {tr("Enable pattern/template sends")}
        </label>
        {draft.patternSupport.enabled && (
          <div className="space-y-3">
            <div className="grid sm:grid-cols-3 gap-3">
              <Field label={tr("Pattern endpoint URL")}><input className={inputCls} dir="ltr" type="url" value={draft.patternSupport.endpointUrl} onChange={(e) => setPattern({ endpointUrl: e.target.value })}/></Field>
              <Field label={tr("Template id field")}><input className={inputCls} dir="ltr" value={draft.patternSupport.templateIdField} onChange={(e) => setPattern({ templateIdField: e.target.value })}/></Field>
              <Field label={tr("Parameters field")}><input className={inputCls} dir="ltr" value={draft.patternSupport.paramsField} onChange={(e) => setPattern({ paramsField: e.target.value })}/></Field>
            </div>
            <div className="space-y-2 border-t border-rm-border pt-3">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={draft.patternSupport.bodyTemplateIsObject} onChange={(e) => setPattern({ bodyTemplateIsObject: e.target.checked })}/>
                {tr("Treat the pattern template as a JSON object")}
              </label>
              <Field label={tr("Pattern request body template")} hint={tr("Optional separate body for pattern/template sends. Leave empty to reuse the main body template.")}>
                <textarea className="rm-input font-mono text-xs min-h-[100px]" dir="ltr" spellCheck={false} value={draft.patternSupport.bodyTemplate} onChange={(e) => setPattern({ bodyTemplate: e.target.value })}/>
              </Field>
              <div className="grid sm:grid-cols-2 gap-3">
                <Field label={tr("Pattern success rule")}>
                  <select className={inputCls} value={draft.patternSupport.successRule.type} onChange={(e) => setPatternRule({ type: e.target.value as RuleDraft["type"] })}>
                    {RULE_TYPES.map((ruleType) => <option key={ruleType} value={ruleType}>{tr(ruleType)}</option>)}
                  </select>
                </Field>
                {(draft.patternSupport.successRule.type === "json_path_equals" || draft.patternSupport.successRule.type === "json_path_truthy" || draft.patternSupport.successRule.type === "json_path_non_empty") && (
                  <Field label={tr("JSON path")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.path} onChange={(e) => setPatternRule({ path: e.target.value })}/></Field>
                )}
                {draft.patternSupport.successRule.type === "json_path_equals" && (
                  <Field label={tr("Expected value")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.expected} onChange={(e) => setPatternRule({ expected: e.target.value })}/></Field>
                )}
                {draft.patternSupport.successRule.type === "text_contains" && (
                  <Field label={tr("Text contains")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.text} onChange={(e) => setPatternRule({ text: e.target.value })}/></Field>
                )}
                {draft.patternSupport.successRule.type === "xml_tag_equals" && (
                  <>
                    <Field label={tr("XML tag")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.tag} onChange={(e) => setPatternRule({ tag: e.target.value })}/></Field>
                    <Field label={tr("Expected value")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.expected} onChange={(e) => setPatternRule({ expected: e.target.value })}/></Field>
                  </>
                )}
                {draft.patternSupport.successRule.type === "numeric_gt" && (
                  <>
                    <Field label={tr("JSON path")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.path} onChange={(e) => setPatternRule({ path: e.target.value })}/></Field>
                    <Field label={tr("Value greater than")}><input className={inputCls} dir="ltr" value={draft.patternSupport.successRule.value} onChange={(e) => setPatternRule({ value: e.target.value })}/></Field>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Success rule")}</h2>
        <p className="text-xs text-rm-muted">{tr("How a provider response is judged as a successful send.")}</p>
        <Field label={tr("Rule type")}>
          <select className={inputCls} value={draft.successRule.type} onChange={(e) => setRule({ type: e.target.value as RuleDraft["type"] })}>
            {RULE_TYPES.map((t) => <option key={t} value={t}>{tr(t)}</option>)}
          </select>
        </Field>
        {(draft.successRule.type === "json_path_equals" || draft.successRule.type === "json_path_truthy" || draft.successRule.type === "json_path_non_empty") && (
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={tr("JSON path")}><input className={inputCls} dir="ltr" value={draft.successRule.path} onChange={(e) => setRule({ path: e.target.value })}/></Field>
            {draft.successRule.type === "json_path_equals" && <Field label={tr("Expected value")} hint={tr("true, false or a string/number.")}><input className={inputCls} dir="ltr" value={draft.successRule.expected} onChange={(e) => setRule({ expected: e.target.value })}/></Field>}
          </div>
        )}
        {draft.successRule.type === "text_contains" && (
          <Field label={tr("Text contains")}><input className={inputCls} dir="ltr" maxLength={200} value={draft.successRule.text} onChange={(e) => setRule({ text: e.target.value })}/></Field>
        )}
        {draft.successRule.type === "xml_tag_equals" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={tr("XML tag")}><input className={inputCls} dir="ltr" value={draft.successRule.tag} onChange={(e) => setRule({ tag: e.target.value })}/></Field>
            <Field label={tr("Expected value")}><input className={inputCls} dir="ltr" value={draft.successRule.expected} onChange={(e) => setRule({ expected: e.target.value })}/></Field>
          </div>
        )}
        {draft.successRule.type === "numeric_gt" && (
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label={tr("JSON path")} hint={tr("Optional. Empty reads the value from the response root.")}><input className={inputCls} dir="ltr" value={draft.successRule.path} onChange={(e) => setRule({ path: e.target.value })}/></Field>
            <Field label={tr("Greater than")}><input className={inputCls} type="number" value={draft.successRule.value} onChange={(e) => setRule({ value: e.target.value })}/></Field>
          </div>
        )}
      </div>
      </>)}

      <div className="rm-admin-card p-5 space-y-3">
        <h2 className="font-semibold text-sm text-rm-dark">{tr("Test send")}</h2>
        <p className="text-xs text-rm-muted">{tr("Saves nothing: the test uses the stored configuration. No OTP code is ever generated or echoed.")}</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label={tr("Recipient mobile")}><input className={inputCls} dir="ltr" inputMode="tel" placeholder="0912…" value={test.to} onChange={(e) => setTest((t) => ({ ...t, to: e.target.value }))}/></Field>
          <Field label={tr("Test message")} hint={tr("Optional. A fixed connectivity message is used when empty.")}><input className={inputCls} maxLength={300} value={test.message} onChange={(e) => setTest((t) => ({ ...t, message: e.target.value }))}/></Field>
        </div>
        <button type="button" className="rm-btn rm-btn-primary" disabled={testBusy || !test.to.trim()} onClick={runTest}>{testBusy ? tr("Sending…") : tr("Send test")}</button>
        {testResult && (
          <div className={`rounded border p-3 text-sm ${testResult.ok ? "border-rm-green text-rm-green" : "border-rm-red text-rm-red"}`} role="status">
            <p className="font-semibold">{testResult.ok ? tr("Test delivered.") : tr("Test failed.")}</p>
            <p className="text-xs mt-1" dir="ltr">{tr("Status code:")} {testResult.statusCode}{testResult.providerMessageId ? ` · ${testResult.providerMessageId}` : ""}</p>
            {testResult.error && <p className="text-xs mt-1" dir="auto">{testResult.error}</p>}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        <button type="button" className="rm-btn rm-btn-primary" style={{ background: "#656080", borderColor: "#656080" }} disabled={busy} onClick={save}>{busy ? tr("Saving…") : tr("Save changes")}</button>
      </div>
    </div>);
}