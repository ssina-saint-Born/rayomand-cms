import { getDb } from "../db";
import { sealGatewaySecret, openGatewaySecret } from "../access/gateways";
import { isValidRecipientFormat, normalizeCountryCode, type RecipientFormat } from "./phone";

export type SmsProviderMode = "protocol" | "legacy_bridge";
export type SmsProfilePreset = "custom" | "basic_form" | "bearer_json" | "header_key_json" | "query_get" | "soap_xml" | "smsir_v1";
export type SmsProtocol = "rest_json" | "form_urlencoded" | "query_string" | "soap_xml";
export type SmsMethod = "POST" | "GET" | "PUT";
export type SmsMultiRecipientMode = "single_per_request" | "array" | "comma_separated";

export type SmsAuth =
    | { type: "none" }
    | { type: "bearer_token"; token: string }
    | { type: "basic_auth"; username: string; password: string }
    | { type: "api_key_header"; headerName: string; value: string; prefix?: string }
    | { type: "query_param"; paramName: string; value: string }
    | { type: "body_fields"; usernameField: string; username: string; passwordField: string; password: string };

export type SmsSuccessRule =
    | { type: "http_2xx_only" }
    | { type: "json_path_equals"; path: string; expected: string | number | boolean }
    | { type: "json_path_truthy"; path: string }
    | { type: "json_path_non_empty"; path: string }
    | { type: "text_contains"; text: string }
    | { type: "xml_tag_equals"; tag: string; expected: string }
    | { type: "numeric_gt"; path?: string; value: number };

export interface SmsPatternSupport {
    enabled: boolean;
    endpointUrl?: string;
    templateIdField?: string;
    paramsField?: string;
    // Optional pattern-specific request body and success rule; when omitted the
    // main bodyTemplate/successRule is used.
    bodyTemplate?: Record<string, any> | string;
    successRule?: SmsSuccessRule;
}

export interface SmsProviderConfig {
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
    auth: SmsAuth;
    headers: Record<string, string>;
    sender: string;
    bodyTemplate: Record<string, any> | string;
    soapOperation: string;
    soapAction: string;
    patternSupport: SmsPatternSupport;
    successRule: SmsSuccessRule;
    timeoutMs: number;
}

export const SMS_PROVIDER_OPTION_KEY = "sms_provider_config";
export const REDACTED_SENTINEL = "__REDACTED__";

const PLACEHOLDERS = new Set([
    "mobile", "mobiles", "message", "sender", "code", "template_id", "template_id_number",
    "vars_json", "vars_array", "username", "password", "api_key",
]);

const FORBIDDEN_HEADERS = new Set([
    "host", "content-length", "transfer-encoding", "connection", "upgrade", "proxy-connection", "te", "trailer", "keep-alive",
]);

export function defaultSmsProviderConfig(): SmsProviderConfig {
    return {
        enabled: false,
        mode: "protocol",
        legacyGatewayId: "",
        profilePreset: "custom",
        protocol: "rest_json",
        method: "POST",
        endpointUrl: "",
        patternEndpointUrl: "",
        allowInsecureHttp: false,
        defaultCountryCode: "",
        recipientFormat: "e164_plus",
        multiRecipientMode: "single_per_request",
        auth: { type: "none" },
        headers: {},
        sender: "",
        bodyTemplate: { mobile: "{mobile}", message: "{message}" },
        soapOperation: "Send",
        soapAction: "",
        patternSupport: { enabled: false },
        successRule: { type: "http_2xx_only" },
        timeoutMs: 8000,
    };
}

export const SMS_PROTOCOL_PRESETS: {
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
}[] = [
    {
        profilePreset: "custom",
        label: "Custom",
        description: "Fully manual protocol, auth and payload configuration.",
        protocol: "rest_json",
        method: "POST",
        authType: "none",
        fields: ["protocol", "method", "endpointUrl", "auth", "headers", "bodyTemplate", "successRule"],
        defaultHeaders: { Accept: "application/json" },
        defaultBodyTemplate: { mobile: "{mobile}", message: "{message}" },
    },
    {
        profilePreset: "basic_form",
        label: "Basic auth + form",
        description: "HTTP Basic (or username/password body fields) with application/x-www-form-urlencoded payload.",
        protocol: "form_urlencoded",
        method: "POST",
        authType: "basic_auth",
        fields: ["endpointUrl", "auth.username", "auth.password", "bodyTemplate", "successRule"],
        defaultHeaders: { Accept: "application/json" },
        defaultBodyTemplate: { username: "{username}", password: "{password}", mobile: "{mobile}", message: "{message}" },
    },
    {
        profilePreset: "bearer_json",
        label: "Bearer token + JSON",
        description: "Authorization: Bearer token with a JSON REST body.",
        protocol: "rest_json",
        method: "POST",
        authType: "bearer_token",
        fields: ["endpointUrl", "auth.token", "bodyTemplate", "successRule"],
        defaultHeaders: { "Content-Type": "application/json", Accept: "application/json" },
        defaultBodyTemplate: { mobile: "{mobile}", message: "{message}" },
    },
    {
        profilePreset: "header_key_json",
        label: "API key header + JSON",
        description: "API key in a custom header (e.g. X-API-Key) with a JSON REST body.",
        protocol: "rest_json",
        method: "POST",
        authType: "api_key_header",
        fields: ["endpointUrl", "auth.headerName", "auth.value", "auth.prefix", "bodyTemplate", "successRule"],
        defaultHeaders: { "Content-Type": "application/json", Accept: "application/json" },
        defaultBodyTemplate: { mobile: "{mobile}", message: "{message}" },
    },
    {
        profilePreset: "query_get",
        label: "Query string GET",
        description: "GET request where credentials and message travel as query parameters.",
        protocol: "query_string",
        method: "GET",
        authType: "query_param",
        fields: ["endpointUrl", "auth.paramName", "auth.value", "bodyTemplate", "successRule"],
        defaultHeaders: { Accept: "application/json, text/plain" },
        defaultBodyTemplate: { username: "{username}", password: "{password}", to: "{mobile}", message: "{message}" },
    },
    {
        profilePreset: "soap_xml",
        label: "SOAP 1.1 XML",
        description: "SOAP 1.1 envelope with XML-escaped fields and optional SOAPAction header.",
        protocol: "soap_xml",
        method: "POST",
        authType: "basic_auth",
        fields: ["endpointUrl", "soapOperation", "soapAction", "auth.username", "auth.password", "bodyTemplate", "successRule"],
        defaultHeaders: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "\"\"" },
        defaultBodyTemplate: { username: "{username}", password: "{password}", from: "{sender}", to: "{mobile}", text: "{message}" },
    },
    {
        profilePreset: "smsir_v1",
        label: "SMS.ir — API Key (v1)",
        description: "SMS.ir v1 REST API (X-API-KEY): bulk send/bulk and pattern send/verify with an array of name/value parameters.",
        protocol: "rest_json",
        method: "POST",
        authType: "api_key_header",
        fields: ["endpointUrl", "auth.headerName", "auth.value", "sender", "bodyTemplate", "successRule", "patternSupport"],
        defaultHeaders: { "Content-Type": "application/json", Accept: "application/json" },
        defaultBodyTemplate: { lineNumber: "{sender}", messageText: "{message}", mobiles: "{mobiles}", sendDateTime: null },
        defaultEndpointUrl: "https://api.sms.ir/v1/send/bulk",
        defaultSuccessRule: { type: "json_path_truthy", path: "data.packId" },
        defaultPatternSupport: {
            enabled: true,
            endpointUrl: "https://api.sms.ir/v1/send/verify",
            templateIdField: "templateId",
            paramsField: "parameters",
            bodyTemplate: { mobile: "{mobile}", templateId: "{template_id_number}", parameters: "{vars_array}" },
            successRule: { type: "json_path_truthy", path: "data.messageId" },
        },
    },
];

const PRESET_IDS = new Set(SMS_PROTOCOL_PRESETS.map((p) => p.profilePreset));
const PROTOCOLS = new Set<SmsProtocol>(["rest_json", "form_urlencoded", "query_string", "soap_xml"]);
const METHODS = new Set<SmsMethod>(["POST", "GET", "PUT"]);
const MULTI_MODES = new Set<SmsMultiRecipientMode>(["single_per_request", "array", "comma_separated"]);
const AUTH_TYPES = new Set(["none", "bearer_token", "basic_auth", "api_key_header", "query_param", "body_fields"]);
const RULE_TYPES = new Set([
    "http_2xx_only", "json_path_equals", "json_path_truthy", "json_path_non_empty", "text_contains", "xml_tag_equals", "numeric_gt",
]);

export function isPreserveSecret(value: unknown): boolean {
    if (value === undefined || value === null)
        return true;
    if (typeof value !== "string")
        return false;
    const v = value.trim();
    return v === "" || v === "***" || v === REDACTED_SENTINEL;
}

// Redaction markers sent back by the admin UI for preserved secrets.
export function isRedactionSentinel(value: unknown): boolean {
    if (typeof value !== "string")
        return false;
    const v = value.trim();
    return v === "***" || v === REDACTED_SENTINEL;
}

// Structural protocol headers are safe to show verbatim to the admin UI; every
// other custom header value is treated as secret (fail-closed) and masked.
const NON_SECRET_HEADERS = new Set(["content-type", "accept"]);

export function isNonSecretHeader(name: string): boolean {
    return NON_SECRET_HEADERS.has(String(name || "").toLowerCase());
}

function asString(value: unknown): string {
    return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function validHeaderName(name: string): boolean {
    if (!/^[A-Za-z0-9-]+$/.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase()) || name.length > 64)
        return false;
    const lower = name.toLowerCase();
    return lower !== "__proto__" && lower !== "constructor" && lower !== "prototype";
}

function validHeaderValue(value: string): boolean {
    return typeof value === "string" && value.length <= 2000 && !/[\r\n\0]/.test(value);
}

function validFieldName(name: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name)
        && name !== "__proto__" && name !== "constructor" && name !== "prototype";
}

function validPath(path: string): boolean {
    if (!path || path.length > 200)
        return false;
    const parts = path.split(".");
    return parts.every((p) => /^[A-Za-z0-9_$-]+$/.test(p) && p !== "__proto__" && p !== "constructor" && p !== "prototype");
}

function checkPlaceholders(text: string): string | null {
    const matches = text.match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) || [];
    for (const m of matches) {
        const name = m.slice(1, -1).toLowerCase();
        if (!PLACEHOLDERS.has(name))
            return `Unknown template placeholder ${m}. Allowed: ${Array.from(PLACEHOLDERS).map((p) => `{${p}}`).join(", ")}.`;
    }
    return null;
}

function validateTemplate(value: unknown, depth: number): string | null {
    if (depth > 6)
        return "bodyTemplate is nested too deeply.";
    if (typeof value === "string")
        return checkPlaceholders(value);
    if (typeof value === "number" || typeof value === "boolean" || value === null)
        return null;
    if (Array.isArray(value)) {
        for (const item of value) {
            const err = validateTemplate(item, depth + 1);
            if (err)
                return err;
        }
        return null;
    }
    if (typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (k === "__proto__" || k === "constructor" || k === "prototype" || k.length > 100)
                return "bodyTemplate contains an unsafe key.";
            const err = validateTemplate(v, depth + 1);
            if (err)
                return err;
        }
        return null;
    }
    return "bodyTemplate values must be strings, numbers, booleans, arrays or objects.";
}

function validateUrlSyntax(raw: string, allowInsecureHttp: boolean, label: string): string | null {
    if (!raw)
        return `${label} is required.`;
    let url: URL;
    try {
        url = new URL(raw);
    }
    catch {
        return `${label} is not a valid URL.`;
    }
    if (url.username || url.password)
        return `${label} must not embed credentials.`;
    if (url.protocol !== "https:" && url.protocol !== "http:")
        return `${label} must use https:// (or http:// only when allowInsecureHttp is enabled).`;
    if (url.protocol === "http:" && !allowInsecureHttp)
        return `${label} uses http://; enable allowInsecureHttp for local/allowlisted test gateways.`;
    if (raw.length > 2048)
        return `${label} is too long.`;
    return null;
}

function parseHeaders(input: unknown): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
    if (input === undefined || input === null)
        return { ok: true, headers: {} };
    if (typeof input !== "object" || Array.isArray(input))
        return { ok: false, error: "headers must be an object mapping header names to values." };
    const out: Record<string, string> = {};
    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length > 30)
        return { ok: false, error: "Too many custom headers (max 30)." };
    for (const [name, value] of entries) {
        if (!validHeaderName(name))
            return { ok: false, error: `Header "${name}" is not allowed.` };
        if (typeof value !== "string" || !validHeaderValue(value))
            return { ok: false, error: `Header "${name}" has an invalid value.` };
        out[name] = value;
    }
    return { ok: true, headers: out };
}

function parseAuth(
    input: any,
    existing: SmsAuth,
    clear: Set<string>,
): { ok: true; auth: SmsAuth } | { ok: false; error: string } {
    if (!input || typeof input !== "object" || Array.isArray(input))
        return { ok: false, error: "auth must be an object." };
    const type = asString(input.type || "none").toLowerCase();
    if (!AUTH_TYPES.has(type))
        return { ok: false, error: "Unsupported auth type." };
    const sameType = existing.type === type;
    const keep = (incoming: unknown, fallback: string, clearKey: string) => {
        if (clear.has(clearKey))
            return "";
        if (isPreserveSecret(incoming))
            return sameType ? fallback : "";
        return typeof incoming === "string" ? incoming : String(incoming);
    };

    if (type === "none")
        return { ok: true, auth: { type: "none" } };

    if (type === "bearer_token") {
        const token = keep(input.token, sameType ? (existing as any).token || "" : "", "bearer_token");
        return { ok: true, auth: { type: "bearer_token", token: token.trim() } };
    }

    if (type === "basic_auth") {
        const username = asString(input.username).trim();
        if (!username || username.length > 200 || /[\r\n\0]/.test(username))
            return { ok: false, error: "basic_auth requires a username (or SID)." };
        const password = keep(input.password, sameType ? (existing as any).password || "" : "", "password");
        if (/[\r\n\0]/.test(password))
            return { ok: false, error: "basic_auth password contains control characters." };
        return { ok: true, auth: { type: "basic_auth", username, password } };
    }

    if (type === "api_key_header") {
        const headerName = asString(input.headerName).trim() || "X-API-Key";
        if (!validHeaderName(headerName))
            return { ok: false, error: "api_key_header has an invalid or forbidden header name." };
        const prefix = asString(input.prefix);
        if (!validHeaderValue(prefix))
            return { ok: false, error: "api_key_header prefix is invalid." };
        const value = keep(input.value, sameType ? (existing as any).value || "" : "", "api_key");
        if (!validHeaderValue(value))
            return { ok: false, error: "api_key_header value is invalid." };
        return { ok: true, auth: { type: "api_key_header", headerName, value: value.trim(), prefix } };
    }

    if (type === "query_param") {
        const paramName = asString(input.paramName).trim() || "api_key";
        if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(paramName))
            return { ok: false, error: "query_param has an invalid parameter name." };
        const value = keep(input.value, sameType ? (existing as any).value || "" : "", "query_value");
        if (!validHeaderValue(value))
            return { ok: false, error: "query_param value is invalid." };
        return { ok: true, auth: { type: "query_param", paramName, value: value.trim() } };
    }

    // body_fields
    const usernameField = asString(input.usernameField).trim() || "username";
    const passwordField = asString(input.passwordField).trim() || "password";
    if (!validFieldName(usernameField) || !validFieldName(passwordField))
        return { ok: false, error: "body_fields has an invalid field name." };
    const username = asString(input.username).trim();
    if (username.length > 200 || /[\r\n\0]/.test(username))
        return { ok: false, error: "body_fields username is invalid." };
    const password = keep(input.password, sameType ? (existing as any).password || "" : "", "password");
    if (!validHeaderValue(password))
        return { ok: false, error: "body_fields password is invalid." };
    return { ok: true, auth: { type: "body_fields", usernameField, username, passwordField, password } };
}

function parseSuccessRule(input: unknown): { ok: true; rule: SmsSuccessRule } | { ok: false; error: string } {
    if (input === undefined || input === null)
        return { ok: true, rule: { type: "http_2xx_only" } };
    if (typeof input !== "object" || Array.isArray(input))
        return { ok: false, error: "successRule must be an object." };
    const r = input as any;
    const type = asString(r.type || "http_2xx_only");
    if (!RULE_TYPES.has(type))
        return { ok: false, error: "Unsupported successRule type." };
    if (type === "http_2xx_only")
        return { ok: true, rule: { type } };
    if (type === "json_path_equals" || type === "json_path_truthy" || type === "json_path_non_empty") {
        const path = asString(r.path).trim();
        if (!validPath(path))
            return { ok: false, error: "successRule path is invalid or contains a blocked segment." };
        if (type === "json_path_equals") {
            const expected = r.expected;
            if (typeof expected !== "string" && typeof expected !== "number" && typeof expected !== "boolean")
                return { ok: false, error: "json_path_equals requires a string, number or boolean expected value." };
            return { ok: true, rule: { type, path, expected } };
        }
        return { ok: true, rule: { type, path } };
    }
    if (type === "text_contains") {
        const text = asString(r.text);
        if (!text || text.length > 200)
            return { ok: false, error: "text_contains requires a non-empty text (max 200 chars)." };
        return { ok: true, rule: { type, text } };
    }
    if (type === "xml_tag_equals") {
        const tag = asString(r.tag).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/.test(tag))
            return { ok: false, error: "xml_tag_equals has an invalid tag name." };
        if (typeof r.expected !== "string" && typeof r.expected !== "number")
            return { ok: false, error: "xml_tag_equals requires an expected value." };
        return { ok: true, rule: { type, tag, expected: String(r.expected) } };
    }
    // numeric_gt
    const threshold = Number(r.value);
    if (!Number.isFinite(threshold))
        return { ok: false, error: "numeric_gt requires a finite numeric value." };
    const path = r.path === undefined || r.path === null || r.path === "" ? undefined : asString(r.path).trim();
    if (path !== undefined && !validPath(path))
        return { ok: false, error: "numeric_gt path is invalid." };
    return { ok: true, rule: { type: "numeric_gt", path, value: threshold } };
}

function parseClearFlags(input: unknown): Set<string> {
    const out = new Set<string>();
    if (!Array.isArray(input))
        return out;
    for (const raw of input) {
        const value = asString(raw).trim();
        if (value)
            out.add(value.toLowerCase().startsWith("header:") ? "header:" + value.slice(7).toLowerCase() : value.toLowerCase());
    }
    return out;
}

function parseBodyTemplateValue(
    raw: unknown,
    protocol: SmsProtocol,
    fallback: Record<string, any> | string,
    label: string,
): { ok: true; value: Record<string, any> | string } | { ok: false; error: string } {
    let template = raw !== undefined ? raw : fallback;
    if (typeof template === "string" && protocol === "rest_json") {
        try {
            const parsed = JSON.parse(template);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                return { ok: false, error: `${label} must be a JSON object.` };
            template = parsed;
        }
        catch {
            return { ok: false, error: `${label} must be valid JSON.` };
        }
    }
    if (protocol === "rest_json" && (typeof template !== "object" || template === null || Array.isArray(template)))
        return { ok: false, error: `${label} must be an object.` };
    const err = validateTemplate(template, 0);
    if (err)
        return { ok: false, error: err.replace(/^bodyTemplate/i, label) };
    return { ok: true, value: template as Record<string, any> | string };
}

export function parseSmsProviderConfig(
    input: unknown,
    existing: SmsProviderConfig = defaultSmsProviderConfig(),
): { ok: true; config: SmsProviderConfig } | { ok: false; error: string } {
    if (!input || typeof input !== "object" || Array.isArray(input))
        return { ok: false, error: "Configuration payload must be an object." };
    const raw = input as Record<string, any>;
    const clear = parseClearFlags(raw.clearSecrets);
    const base = defaultSmsProviderConfig();

    const enabled = Boolean(raw.enabled);
    const mode = asString(raw.mode || "protocol");
    if (mode !== "protocol" && mode !== "legacy_bridge")
        return { ok: false, error: "mode must be protocol or legacy_bridge." };
    const legacyGatewayId = asString(raw.legacyGatewayId).trim();
    if (legacyGatewayId && !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(legacyGatewayId))
        return { ok: false, error: "legacyGatewayId is invalid." };
    if (legacyGatewayId === "unified")
        return { ok: false, error: "legacyGatewayId cannot point back to the unified gateway." };

    const profilePreset = asString(raw.profilePreset || "custom") as SmsProfilePreset;
    if (!PRESET_IDS.has(profilePreset))
        return { ok: false, error: "Unknown profilePreset." };

    const protocol = asString(raw.protocol || base.protocol) as SmsProtocol;
    if (!PROTOCOLS.has(protocol))
        return { ok: false, error: "Unsupported protocol." };

    const method = asString(raw.method || base.method).toUpperCase() as SmsMethod;
    if (!METHODS.has(method))
        return { ok: false, error: "Unsupported HTTP method." };
    if (protocol === "query_string" && method !== "GET")
        return { ok: false, error: "query_string protocol requires method GET." };
    if (method === "GET" && protocol !== "query_string")
        return { ok: false, error: "GET is only supported with the query_string protocol." };
    if (protocol === "soap_xml" && method !== "POST")
        return { ok: false, error: "soap_xml protocol requires method POST." };

    const allowInsecureHttp = Boolean(raw.allowInsecureHttp);
    const endpointUrl = asString(raw.endpointUrl).trim();
    if (endpointUrl || (mode === "protocol" && enabled)) {
        const err = validateUrlSyntax(endpointUrl, allowInsecureHttp, "endpointUrl");
        if (err)
            return { ok: false, error: err };
    }
    if (mode === "legacy_bridge" && enabled && !legacyGatewayId)
        return { ok: false, error: "legacy_bridge mode requires legacyGatewayId." };
    if (mode === "protocol" && enabled && !endpointUrl)
        return { ok: false, error: "endpointUrl is required when the provider is enabled." };

    const patternEndpointUrl = asString(raw.patternEndpointUrl).trim();
    if (patternEndpointUrl) {
        const err = validateUrlSyntax(patternEndpointUrl, allowInsecureHttp, "patternEndpointUrl");
        if (err)
            return { ok: false, error: err };
    }

    let defaultCountryCode = "";
    const rawCc = asString(raw.defaultCountryCode).trim();
    if (rawCc) {
        const cc = normalizeCountryCode(rawCc);
        if (!cc)
            return { ok: false, error: "defaultCountryCode must be a valid E.164 country code such as +98." };
        defaultCountryCode = `+${cc}`;
    }

    const recipientFormat = asString(raw.recipientFormat || "e164_plus") as RecipientFormat;
    if (!isValidRecipientFormat(recipientFormat))
        return { ok: false, error: "Unsupported recipientFormat." };

    const multiRecipientMode = asString(raw.multiRecipientMode || "single_per_request") as SmsMultiRecipientMode;
    if (!MULTI_MODES.has(multiRecipientMode))
        return { ok: false, error: "Unsupported multiRecipientMode." };

    const authRes = parseAuth(raw.auth, existing.auth, clear);
    if (!authRes.ok)
        return authRes;

    const headersRes = parseHeaders(raw.headers);
    if (!headersRes.ok)
        return headersRes;
    const headers: Record<string, string> = {};
    const existingHeaders = existing.headers || {};
    for (const [name, value] of Object.entries(headersRes.headers)) {
        if (clear.has("header:" + name.toLowerCase()))
            continue;
        const prior = Object.keys(existingHeaders).find((h) => h.toLowerCase() === name.toLowerCase());
        if (isPreserveSecret(value)) {
            // A redaction sentinel is only meaningful for a stored header of
            // the same name; under a new name it must never be stored as the
            // literal header value.
            if (isRedactionSentinel(value) && !prior)
                return { ok: false, error: `Header "${name}" has a redacted placeholder value; send the real value or remove the header.` };
            headers[name] = prior ? existingHeaders[prior] : value;
        }
        else {
            headers[name] = value;
        }
    }

    const sender = asString(raw.sender).trim();
    if (sender.length > 64 || /[\r\n\0]/.test(sender))
        return { ok: false, error: "sender is invalid." };

    const bodyRes = parseBodyTemplateValue(raw.bodyTemplate, protocol, base.bodyTemplate, "bodyTemplate");
    if (!bodyRes.ok)
        return bodyRes;
    const bodyTemplate = bodyRes.value;

    const soapOperation = asString(raw.soapOperation || "Send").trim() || "Send";
    if (protocol === "soap_xml" && !/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(soapOperation))
        return { ok: false, error: "soapOperation contains invalid XML tag characters." };
    const soapAction = asString(raw.soapAction).trim();
    if (soapAction.length > 500 || /[\r\n\0]/.test(soapAction))
        return { ok: false, error: "soapAction is invalid." };

    const inputPattern = raw.patternSupport && typeof raw.patternSupport === "object" ? raw.patternSupport : {};
    const patternEnabled = Boolean(inputPattern.enabled);
    let patternUrl = asString(inputPattern.endpointUrl).trim();
    if (patternUrl) {
        const err = validateUrlSyntax(patternUrl, allowInsecureHttp, "patternSupport.endpointUrl");
        if (err)
            return { ok: false, error: err };
    }
    const templateIdField = asString(inputPattern.templateIdField).trim() || "template_id";
    const paramsField = asString(inputPattern.paramsField).trim() || "vars_json";
    if (!validFieldName(templateIdField) || !validFieldName(paramsField))
        return { ok: false, error: "patternSupport field names are invalid." };
    let patternBodyTemplate: Record<string, any> | string | undefined;
    if (inputPattern.bodyTemplate !== undefined && inputPattern.bodyTemplate !== null) {
        const patternBodyRes = parseBodyTemplateValue(inputPattern.bodyTemplate, protocol, base.bodyTemplate, "patternSupport.bodyTemplate");
        if (!patternBodyRes.ok)
            return patternBodyRes;
        patternBodyTemplate = patternBodyRes.value;
    }
    let patternSuccessRule: SmsSuccessRule | undefined;
    if (inputPattern.successRule !== undefined && inputPattern.successRule !== null) {
        const patternRuleRes = parseSuccessRule(inputPattern.successRule);
        if (!patternRuleRes.ok)
            return { ok: false, error: `patternSupport.${patternRuleRes.error}` };
        patternSuccessRule = patternRuleRes.rule;
    }
    const patternSupport: SmsPatternSupport = {
        enabled: patternEnabled,
        ...(patternUrl ? { endpointUrl: patternUrl } : {}),
        templateIdField,
        paramsField,
        ...(patternBodyTemplate !== undefined ? { bodyTemplate: patternBodyTemplate } : {}),
        ...(patternSuccessRule !== undefined ? { successRule: patternSuccessRule } : {}),
    };

    const ruleRes = parseSuccessRule(raw.successRule);
    if (!ruleRes.ok)
        return ruleRes;

    const rawTimeout = Number(raw.timeoutMs);
    const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(20000, Math.max(1000, Math.trunc(rawTimeout))) : 8000;

    const config: SmsProviderConfig = {
        enabled,
        mode,
        legacyGatewayId,
        profilePreset,
        protocol,
        method,
        endpointUrl,
        patternEndpointUrl,
        allowInsecureHttp,
        defaultCountryCode,
        recipientFormat,
        multiRecipientMode,
        auth: authRes.auth,
        headers,
        sender,
        bodyTemplate,
        soapOperation,
        soapAction,
        patternSupport,
        successRule: ruleRes.rule,
        timeoutMs,
    };

    // Enabled protocol providers with credentialed auth must have the secret present.
    if (config.enabled && config.mode === "protocol") {
        const a = config.auth;
        if (a.type === "bearer_token" && !a.token)
            return { ok: false, error: "An enabled bearer_token provider requires a token." };
        if (a.type === "api_key_header" && !a.value)
            return { ok: false, error: "An enabled api_key_header provider requires a value." };
        if (a.type === "query_param" && !a.value)
            return { ok: false, error: "An enabled query_param provider requires a value." };
        if (a.type === "body_fields" && !a.username && !a.password)
            return { ok: false, error: "An enabled body_fields provider requires a username or password." };
    }
    return { ok: true, config };
}

function isSealedEnvelope(value: string): boolean {
    return value.startsWith("v1:") && value.split(":").length === 4;
}

// Decrypt a stored secret. Plaintext (legacy) values pass through unchanged.
function openStoredSecret(value: string): string {
    if (!value)
        return "";
    if (!isSealedEnvelope(value))
        return value;
    try {
        return openGatewaySecret(value);
    }
    catch {
        throw new Error("SMS provider credentials could not be decrypted. Configure GATEWAY_SECRET_KEY (or MAIL_SECRET_KEY).");
    }
}

function sealConfigSecrets(config: SmsProviderConfig): Record<string, any> {
    const auth: any = { ...config.auth };
    if (auth.type === "bearer_token" && auth.token)
        auth.token = sealGatewaySecret(String(auth.token));
    if ((auth.type === "basic_auth" || auth.type === "body_fields") && auth.password)
        auth.password = sealGatewaySecret(String(auth.password));
    if (auth.type === "api_key_header" && auth.value)
        auth.value = sealGatewaySecret(String(auth.value));
    if (auth.type === "query_param" && auth.value)
        auth.value = sealGatewaySecret(String(auth.value));
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(config.headers || {}))
        headers[name] = value ? sealGatewaySecret(value) : "";
    return { ...config, auth, headers };
}

function decryptConfigSecrets(config: SmsProviderConfig): SmsProviderConfig {
    const auth: any = { ...config.auth };
    if (auth.type === "bearer_token" && auth.token)
        auth.token = openStoredSecret(String(auth.token));
    if ((auth.type === "basic_auth" || auth.type === "body_fields") && auth.password)
        auth.password = openStoredSecret(String(auth.password));
    if (auth.type === "api_key_header" && auth.value)
        auth.value = openStoredSecret(String(auth.value));
    if (auth.type === "query_param" && auth.value)
        auth.value = openStoredSecret(String(auth.value));
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(config.headers || {}))
        headers[name] = value ? openStoredSecret(value) : "";
    return { ...config, auth, headers };
}

export interface PublicSmsAuth {
    type: SmsAuth["type"];
    username?: string;
    headerName?: string;
    prefix?: string;
    paramName?: string;
    usernameField?: string;
    passwordField?: string;
    has_token: boolean;
    has_password: boolean;
    has_value: boolean;
    has_api_key: boolean;
}

export interface PublicSmsProviderConfig extends Omit<SmsProviderConfig, "auth" | "headers"> {
    auth: PublicSmsAuth;
    headers: Record<string, string>;
    has_api_key: boolean;
    has_password: boolean;
    has_bearer_token: boolean;
    has_query_value: boolean;
    secret_headers: string[];
}

// Public/admin-facing projection: secrets are replaced by redacted flags only.
export function toPublicSmsProviderConfig(config: SmsProviderConfig): PublicSmsProviderConfig {
    const a = config.auth;
    const auth: PublicSmsAuth = {
        type: a.type,
        has_token: a.type === "bearer_token" && !!a.token,
        has_password: (a.type === "basic_auth" || a.type === "body_fields") && !!a.password,
        has_value: (a.type === "api_key_header" || a.type === "query_param") && !!a.value,
        has_api_key: a.type === "api_key_header" && !!a.value,
    };
    if (a.type === "basic_auth" || a.type === "body_fields")
        auth.username = a.username;
    if (a.type === "body_fields") {
        auth.usernameField = a.usernameField;
        auth.passwordField = a.passwordField;
    }
    if (a.type === "api_key_header") {
        auth.headerName = a.headerName;
        auth.prefix = a.prefix || "";
    }
    if (a.type === "query_param")
        auth.paramName = a.paramName;

    const headers: Record<string, string> = {};
    const secretHeaders: string[] = [];
    for (const [name, value] of Object.entries(config.headers || {})) {
        if (isNonSecretHeader(name)) {
            headers[name] = value;
            continue;
        }
        headers[name] = value ? "***" : "";
        if (value)
            secretHeaders.push(name);
    }
    const { auth: _a, headers: _h, ...rest } = config;
    return {
        ...rest,
        auth,
        headers,
        has_api_key: auth.has_api_key,
        has_password: auth.has_password,
        has_bearer_token: auth.has_token,
        has_query_value: a.type === "query_param" && !!a.value,
        secret_headers: secretHeaders,
    };
}

export function isSmsProviderConfigured(config: SmsProviderConfig): boolean {
    if (!config.enabled)
        return false;
    return config.mode === "legacy_bridge" ? !!config.legacyGatewayId : !!config.endpointUrl;
}

// Load the unified provider config from the options table. A missing row yields
// the disabled default; stored plaintext secrets remain readable (legacy).
export async function loadSmsProviderConfig(): Promise<SmsProviderConfig> {
    const row = await getDb().one("SELECT value FROM options WHERE name=$1", SMS_PROVIDER_OPTION_KEY);
    if (!row || !row.value)
        return defaultSmsProviderConfig();
    let parsed: unknown;
    try {
        parsed = JSON.parse(String(row.value));
    }
    catch {
        return defaultSmsProviderConfig();
    }
    const res = parseSmsProviderConfig(parsed, defaultSmsProviderConfig());
    if (!res.ok)
        throw new Error(`Stored SMS provider configuration is invalid: ${res.error}`);
    return decryptConfigSecrets(res.config);
}

// Validate, preserve untouched secrets, seal sensitive fields and persist.
export async function saveSmsProviderConfig(
    input: unknown,
): Promise<{ ok: true; config: SmsProviderConfig } | { ok: false; error: string }> {
    let existing: SmsProviderConfig;
    try {
        existing = await loadSmsProviderConfig();
    }
    catch (e) {
        return { ok: false, error: (e as Error).message || "Could not load the existing SMS provider configuration." };
    }
    const res = parseSmsProviderConfig(input, existing);
    if (!res.ok)
        return res;
    let stored: Record<string, any>;
    try {
        stored = sealConfigSecrets(res.config);
    }
    catch (e) {
        return { ok: false, error: (e as Error).message || "Could not encrypt SMS provider credentials." };
    }
    await getDb().execute(
        "INSERT INTO options (name,value) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET value=EXCLUDED.value",
        SMS_PROVIDER_OPTION_KEY,
        JSON.stringify(stored),
    );
    return { ok: true, config: res.config };
}
