import { redactSecrets, safeFetch, validateOutboundUrl } from "./ssrf";
import type { SmsProviderConfig, SmsSuccessRule } from "./config";

export interface ProtocolSendInput {
    recipients: string[];
    recipientsFormatted: string[];
    message: string;
    sender: string;
    code?: string;
    templateId?: string;
    vars?: Record<string, string>;
    pattern?: boolean;
}

export interface ProtocolResult {
    ok: boolean;
    statusCode: number;
    providerMessageId: string | null;
    error?: string;
    attempts: number;
}

interface PlaceholderContext {
    mobile: string;
    mobiles: string | string[];
    message: string;
    sender: string;
    code: string;
    template_id: string;
    template_id_number: string | number;
    vars_json: string | Record<string, unknown>;
    vars_array: Array<{ name: string; value: string }>;
    username: string;
    password: string;
    api_key: string;
}

// ── Escaping ────────────────────────────────────────────────────────────────

export function escapeXml(value: unknown): string {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

export function decodeXmlEntities(value: string): string {
    return String(value ?? "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&apos;/g, "'")
        .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d{1,7});/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&amp;/g, "&");
}

// Extract the text content of the first matching XML tag using linear scans
// (no backtracking regex over provider responses).
export function extractXmlTag(xml: string, tag: string): string | null {
    const source = String(xml ?? "");
    const lower = source.toLowerCase();
    const openLower = tag.toLowerCase();
    let pos = 0;
    while (pos < source.length) {
        const lt = source.indexOf("<", pos);
        if (lt < 0)
            return null;
        const nextChar = source[lt + 1] || "";
        if (nextChar === "/" || nextChar === "?" || nextChar === "!") {
            pos = lt + 1;
            continue;
        }
        let i = lt + 1;
        while (i < source.length && /[A-Za-z0-9_.:-]/.test(source[i]))
            i++;
        const name = source.slice(lt + 1, i).toLowerCase();
        if (name !== openLower) {
            pos = lt + 1;
            continue;
        }
        // Find the end of this opening tag.
        let gt = i;
        let inQuote = "";
        while (gt < source.length) {
            const ch = source[gt];
            if (inQuote) {
                if (ch === inQuote)
                    inQuote = "";
            }
            else if (ch === "\"" || ch === "'") {
                inQuote = ch;
            }
            else if (ch === ">") {
                break;
            }
            gt++;
        }
        if (gt >= source.length)
            return null;
        const selfClosing = source[gt - 1] === "/";
        if (selfClosing)
            return "";
        const contentStart = gt + 1;
        const closeToken = `</${openLower}`;
        const closeAt = lower.indexOf(closeToken, contentStart);
        if (closeAt < 0)
            return null;
        let raw = source.slice(contentStart, closeAt).trim();
        const cdataMatch = raw.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
        if (cdataMatch)
            raw = cdataMatch[1];
        else
            raw = decodeXmlEntities(raw);
        return raw.trim();
    }
    return null;
}

function buildXmlFields(value: unknown, depth: number): string {
    if (depth > 6)
        return "";
    if (Array.isArray(value))
        return value.map((item) => buildXmlFields(item, depth + 1)).join("");
    if (value !== null && typeof value === "object") {
        let out = "";
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key))
                continue;
            if (Array.isArray(child)) {
                for (const item of child)
                    out += `<${key}>${buildXmlFields(item, depth + 1)}</${key}>`;
            }
            else if (child !== null && typeof child === "object") {
                out += `<${key}>${buildXmlFields(child, depth + 1)}</${key}>`;
            }
            else {
                out += `<${key}>${escapeXml(child)}</${key}>`;
            }
        }
        return out;
    }
    return escapeXml(value);
}

export function buildSoapEnvelope(operation: string, innerFieldsXml: string): string {
    return (
        `<?xml version="1.0" encoding="utf-8"?>` +
        `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
        `<soap:Body><${operation}>${innerFieldsXml}</${operation}></soap:Body>` +
        `</soap:Envelope>`
    );
}

// ── Placeholder substitution ────────────────────────────────────────────────

const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function lookupPlaceholder(name: string, ctx: PlaceholderContext): string | string[] | Record<string, unknown> | undefined {
    const key = name.toLowerCase();
    if (key in ctx) {
        const v = (ctx as unknown as Record<string, unknown>)[key];
        return v as any;
    }
    return undefined;
}

function substituteString(template: string, ctx: PlaceholderContext, exactTyped: boolean): unknown {
    const exact = template.match(/^\{([A-Za-z_][A-Za-z0-9_]*)\}$/);
    if (exact) {
        const value = lookupPlaceholder(exact[1], ctx);
        if (value !== undefined)
            return exactTyped && typeof value !== "string" ? value : Array.isArray(value) ? value.join(",") : typeof value === "object" ? JSON.stringify(value) : String(value);
        return template;
    }
    return template.replace(PLACEHOLDER_RE, (whole, name) => {
        const value = lookupPlaceholder(name, ctx);
        if (value === undefined)
            return whole;
        if (Array.isArray(value))
            return value.join(",");
        if (typeof value === "object")
            return JSON.stringify(value);
        return String(value);
    });
}

function substituteStructured(template: unknown, ctx: PlaceholderContext, typed: boolean, depth = 0): unknown {
    if (depth > 8)
        return template;
    if (typeof template === "string")
        return substituteString(template, ctx, typed);
    if (Array.isArray(template))
        return template.map((item) => substituteStructured(item, ctx, typed, depth + 1));
    if (template && typeof template === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(template as Record<string, unknown>))
            out[key] = substituteStructured(value, ctx, typed, depth + 1);
        return out;
    }
    return template;
}

// Parse a trusted form/query template into key/value template pairs before
// substitution so injected "&" or "=" in values stays encoded by URLSearchParams.
function parsePairs(template: string): [string, string][] {
    const out: [string, string][] = [];
    for (const part of String(template || "").split("&")) {
        if (!part)
            continue;
        const idx = part.indexOf("=");
        if (idx < 0)
            out.push([part, ""]);
        else
            out.push([part.slice(0, idx), part.slice(idx + 1)]);
    }
    return out;
}

function templateHasPlaceholder(template: unknown, names: string[]): boolean {
    const text = typeof template === "string" ? template : JSON.stringify(template ?? "");
    return names.some((n) => text.includes(`{${n}}`));
}

function effectiveTemplate(config: SmsProviderConfig, input: ProtocolSendInput): Record<string, any> | string {
    const isPattern = !!input.pattern || !!input.templateId;
    const usePatternBody = isPattern && config.patternSupport?.enabled && config.patternSupport.bodyTemplate !== undefined;
    let template = usePatternBody ? config.patternSupport!.bodyTemplate! : config.bodyTemplate;
    if (isPattern && config.patternSupport?.enabled) {
        const idField = config.patternSupport.templateIdField || "template_id";
        const paramsField = config.patternSupport.paramsField || "vars_json";
        const objTemplate = typeof template === "object" && template !== null && !Array.isArray(template)
            ? template as Record<string, unknown>
            : null;
        const idPlaceholder = templateHasPlaceholder(template, ["template_id", "template_id_number", "code"]) || !!(objTemplate && idField in objTemplate);
        const varsPlaceholder = templateHasPlaceholder(template, ["vars_json", "vars_array"]) || !!(objTemplate && paramsField in objTemplate);
        if (config.protocol === "rest_json") {
            const obj: Record<string, unknown> = typeof template === "string" ? JSON.parse(template) : { ...(template as Record<string, unknown>) };
            if (!idPlaceholder)
                obj[idField] = "{template_id}";
            if (!varsPlaceholder)
                obj[paramsField] = "{vars_json}";
            return obj;
        }
        if (config.protocol === "soap_xml") {
            if (typeof template === "object" && template !== null && !Array.isArray(template)) {
                const obj: Record<string, unknown> = { ...(template as Record<string, unknown>) };
                if (!idPlaceholder)
                    obj[idField] = "{template_id}";
                if (!varsPlaceholder)
                    obj[paramsField] = "{vars_json}";
                return obj;
            }
        }
        // form/query string templates
        if (typeof template === "string") {
            let text = template;
            if (!idPlaceholder)
                text += (text ? "&" : "") + `${encodeURIComponent(idField)}={template_id}`;
            if (!varsPlaceholder)
                text += (text ? "&" : "") + `${encodeURIComponent(paramsField)}={vars_json}`;
            return text;
        }
    }
    return template;
}

// ── Success rule evaluation ─────────────────────────────────────────────────

const BLOCKED_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function getJsonPath(root: unknown, path: string): unknown {
    let current: any = root;
    for (const segment of String(path || "").split(".")) {
        if (!segment || BLOCKED_PATH_SEGMENTS.has(segment))
            return undefined;
        if (current === null || current === undefined || typeof current !== "object")
            return undefined;
        if (!Object.prototype.hasOwnProperty.call(current, segment))
            return undefined;
        current = current[segment];
    }
    return current;
}

export interface SuccessEvalInput {
    statusCode: number;
    bodyText: string;
    json: unknown;
}

export function evaluateSuccessRule(rule: SmsSuccessRule, res: SuccessEvalInput): { ok: boolean; error?: string } {
    const httpOk = res.statusCode >= 200 && res.statusCode < 300;
    if (!httpOk)
        return { ok: false, error: `Provider returned HTTP ${res.statusCode}.` };
    switch (rule.type) {
        case "http_2xx_only":
            return { ok: true };
        case "json_path_equals": {
            if (res.json === null || res.json === undefined)
                return { ok: false, error: "Provider response is not valid JSON." };
            const actual = getJsonPath(res.json, rule.path);
            if (actual === undefined || actual === null)
                return { ok: false, error: `Response path ${rule.path} is missing.` };
            if (String(actual) !== String(rule.expected))
                return { ok: false, error: `Response path ${rule.path} did not equal the expected value.` };
            return { ok: true };
        }
        case "json_path_truthy": {
            if (res.json === null || res.json === undefined)
                return { ok: false, error: "Provider response is not valid JSON." };
            const actual = getJsonPath(res.json, rule.path);
            if (!actual)
                return { ok: false, error: `Response path ${rule.path} is not truthy.` };
            return { ok: true };
        }
        case "json_path_non_empty": {
            if (res.json === null || res.json === undefined)
                return { ok: false, error: "Provider response is not valid JSON." };
            const actual = getJsonPath(res.json, rule.path);
            let nonEmpty = false;
            if (typeof actual === "string")
                nonEmpty = actual.trim().length > 0;
            else if (Array.isArray(actual))
                nonEmpty = actual.length > 0;
            else if (actual && typeof actual === "object")
                nonEmpty = Object.keys(actual as Record<string, unknown>).length > 0;
            else if (typeof actual === "number")
                nonEmpty = Number.isFinite(actual);
            if (!nonEmpty)
                return { ok: false, error: `Response path ${rule.path} is empty.` };
            return { ok: true };
        }
        case "text_contains":
            return res.bodyText.includes(rule.text)
                ? { ok: true }
                : { ok: false, error: "Provider response did not contain the expected text." };
        case "xml_tag_equals": {
            const value = extractXmlTag(res.bodyText, rule.tag);
            if (value === null)
                return { ok: false, error: `Response XML tag <${rule.tag}> is missing.` };
            if (value !== rule.expected)
                return { ok: false, error: `Response XML tag <${rule.tag}> did not equal the expected value.` };
            return { ok: true };
        }
        case "numeric_gt": {
            let raw: unknown;
            if (rule.path) {
                if (res.json === null || res.json === undefined)
                    return { ok: false, error: "Provider response is not valid JSON." };
                raw = getJsonPath(res.json, rule.path);
            }
            else {
                raw = res.bodyText.trim();
            }
            if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === ""))
                return { ok: false, error: "Numeric comparison value is missing or empty." };
            const numeric = typeof raw === "number" ? raw : Number(String(raw).trim());
            if (!Number.isFinite(numeric))
                return { ok: false, error: "Numeric comparison value is not a finite number." };
            if (!(numeric > rule.value))
                return { ok: false, error: `Response value ${numeric} is not greater than ${rule.value}.` };
            return { ok: true };
        }
        default:
            return { ok: false, error: "Unsupported success rule." };
    }
}

// ── Request construction ────────────────────────────────────────────────────

interface BuiltRequest {
    url: URL;
    method: string;
    headers: Record<string, string>;
    body?: string;
}

function collectSecrets(config: SmsProviderConfig): string[] {
    const secrets: string[] = [];
    const a = config.auth;
    if (a.type === "bearer_token" && a.token)
        secrets.push(a.token);
    if ((a.type === "basic_auth" || a.type === "body_fields") && a.password)
        secrets.push(a.password);
    if ((a.type === "api_key_header" || a.type === "query_param") && a.value)
        secrets.push(a.value);
    for (const value of Object.values(config.headers || {}))
        if (value)
            secrets.push(value);
    return secrets.filter((s) => s.length >= 3);
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
    const lower = name.toLowerCase();
    return Object.keys(headers).some((h) => h.toLowerCase() === lower);
}

function scalarToString(value: unknown): string {
    if (value === null || value === undefined)
        return "";
    if (typeof value === "object")
        return JSON.stringify(value);
    return String(value);
}

function placeholderCtx(config: SmsProviderConfig, input: ProtocolSendInput): PlaceholderContext {
    const a = config.auth;
    const username = a.type === "basic_auth" || a.type === "body_fields" ? a.username : "";
    const password = a.type === "basic_auth" || a.type === "body_fields" ? a.password : "";
    const apiKey = a.type === "api_key_header" || a.type === "query_param"
        ? a.value
        : a.type === "bearer_token" ? a.token : "";
    const formatted = input.recipientsFormatted.length ? input.recipientsFormatted : input.recipients;
    const joined = formatted.join(",");
    const vars = input.vars || {};
    const templateIdRaw = input.templateId ?? input.code ?? "";
    const templateIdText = String(templateIdRaw);
    const templateIdNumber = /^\d+$/.test(templateIdText) ? Number(templateIdText) : templateIdText;
    return {
        mobile: formatted.length === 1 ? formatted[0] : joined,
        mobiles: config.multiRecipientMode === "array" && config.protocol === "rest_json" ? formatted : joined,
        message: input.message,
        sender: input.sender || config.sender || "",
        code: input.code ?? "",
        template_id: String(templateIdRaw),
        template_id_number: templateIdNumber,
        vars_json: config.protocol === "rest_json" ? vars : JSON.stringify(vars),
        vars_array: Object.entries(vars).map(([name, value]) => ({ name, value: String(value) })),
        username,
        password,
        api_key: apiKey,
    };
}

function substituteXmlEscaped(template: string, ctx: PlaceholderContext): string {
    return String(template).replace(PLACEHOLDER_RE, (whole, name) => {
        const value = lookupPlaceholder(name, ctx);
        if (value === undefined)
            return whole;
        return escapeXml(scalarToString(value));
    });
}

function applyAuth(config: SmsProviderConfig, url: URL, headers: Record<string, string>): void {
    const a = config.auth;
    if (a.type === "bearer_token" && a.token) {
        headers["Authorization"] = `Bearer ${a.token}`;
    }
    else if (a.type === "basic_auth") {
        headers["Authorization"] = "Basic " + Buffer.from(`${a.username}:${a.password}`, "utf8").toString("base64");
    }
    else if (a.type === "api_key_header" && a.value) {
        const prefix = a.prefix || "";
        const value = prefix
            ? (prefix.endsWith(":") || /\s$/.test(prefix) ? prefix + a.value : `${prefix} ${a.value}`)
            : a.value;
        headers[a.headerName] = value;
    }
    else if (a.type === "query_param" && a.value) {
        url.searchParams.set(a.paramName, a.value);
    }
}

function buildProtocolRequest(config: SmsProviderConfig, input: ProtocolSendInput, endpointUrl: string): BuiltRequest {
    const ctx = placeholderCtx(config, input);
    const headers: Record<string, string> = { Accept: "application/json", ...(config.headers || {}) };
    const url = new URL(endpointUrl);
    const template = effectiveTemplate(config, input);
    const bodyFields = config.auth.type === "body_fields" ? config.auth : null;
    let body: string | undefined;

    if (config.protocol === "rest_json") {
        const obj = substituteStructured(template, ctx, true) as Record<string, unknown>;
        if (bodyFields) {
            if (bodyFields.username && !(bodyFields.usernameField in obj))
                obj[bodyFields.usernameField] = bodyFields.username;
            if (bodyFields.password && !(bodyFields.passwordField in obj))
                obj[bodyFields.passwordField] = bodyFields.password;
        }
        body = JSON.stringify(obj);
        if (!hasHeader(headers, "content-type"))
            headers["Content-Type"] = "application/json; charset=utf-8";
    }
    else if (config.protocol === "form_urlencoded") {
        const params = new URLSearchParams();
        if (typeof template === "string") {
            for (const [k, v] of parsePairs(template))
                params.append(scalarToString(substituteString(k, ctx, false)), scalarToString(substituteString(v, ctx, false)));
        }
        else if (template && typeof template === "object") {
            for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
                const sub = substituteStructured(v, ctx, false);
                if (Array.isArray(sub))
                    sub.forEach((item) => params.append(k, scalarToString(item)));
                else
                    params.append(k, scalarToString(sub));
            }
        }
        if (bodyFields) {
            if (bodyFields.username)
                params.set(bodyFields.usernameField, bodyFields.username);
            if (bodyFields.password)
                params.set(bodyFields.passwordField, bodyFields.password);
        }
        body = params.toString();
        if (!hasHeader(headers, "content-type"))
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=utf-8";
    }
    else if (config.protocol === "query_string") {
        if (typeof template === "string") {
            for (const [k, v] of parsePairs(template))
                url.searchParams.append(scalarToString(substituteString(k, ctx, false)), scalarToString(substituteString(v, ctx, false)));
        }
        else if (template && typeof template === "object") {
            for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
                const sub = substituteStructured(v, ctx, false);
                if (Array.isArray(sub))
                    sub.forEach((item) => url.searchParams.append(k, scalarToString(item)));
                else
                    url.searchParams.append(k, scalarToString(sub));
            }
        }
        if (bodyFields) {
            if (bodyFields.username)
                url.searchParams.set(bodyFields.usernameField, bodyFields.username);
            if (bodyFields.password)
                url.searchParams.set(bodyFields.passwordField, bodyFields.password);
        }
    }
    else {
        // soap_xml
        let inner: string;
        if (typeof template === "string") {
            inner = substituteXmlEscaped(template, ctx);
            if (bodyFields) {
                if (bodyFields.username)
                    inner += `<${bodyFields.usernameField}>${escapeXml(bodyFields.username)}</${bodyFields.usernameField}>`;
                if (bodyFields.password)
                    inner += `<${bodyFields.passwordField}>${escapeXml(bodyFields.password)}</${bodyFields.passwordField}>`;
            }
        }
        else {
            const sub = substituteStructured(template, ctx, false);
            const fields: Record<string, unknown> = sub && typeof sub === "object" && !Array.isArray(sub)
                ? { ...(sub as Record<string, unknown>) }
                : { body: sub };
            if (bodyFields) {
                if (bodyFields.username && !(bodyFields.usernameField in fields))
                    fields[bodyFields.usernameField] = bodyFields.username;
                if (bodyFields.password && !(bodyFields.passwordField in fields))
                    fields[bodyFields.passwordField] = bodyFields.password;
            }
            inner = buildXmlFields(fields, 0);
        }
        body = buildSoapEnvelope(config.soapOperation, inner);
        if (!hasHeader(headers, "content-type"))
            headers["Content-Type"] = "text/xml; charset=utf-8";
        if (config.soapAction && !hasHeader(headers, "soapaction"))
            headers["SOAPAction"] = config.soapAction;
    }

    applyAuth(config, url, headers);

    const cleanHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers))
        cleanHeaders[name] = String(value ?? "").replace(/[\r\n\0]/g, "");

    return {
        url,
        method: config.method,
        headers: cleanHeaders,
        body: config.method === "GET" ? undefined : body,
    };
}

// ── Provider message id extraction ──────────────────────────────────────────

const MESSAGE_ID_KEYS = [
    "messageid", "message_id", "msgid", "msg_id", "recid", "rec_id", "packid", "pack_id",
    "bulkid", "bulk_id", "trackingid", "tracking_id", "uid", "id", "value",
];

export function extractProviderMessageId(json: unknown): string | null {
    if (!json || typeof json !== "object")
        return null;
    const found = new Map<string, string>();
    const walk = (node: unknown, depth: number) => {
        if (depth > 3 || !node || typeof node !== "object")
            return;
        if (Array.isArray(node)) {
            for (const item of node.slice(0, 20))
                walk(item, depth + 1);
            return;
        }
        for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
            const lower = key.toLowerCase();
            if (!found.has(lower) && (typeof value === "string" || typeof value === "number")) {
                const str = String(value).trim();
                if (str && str.length <= 128 && !/^(true|false)$/i.test(str))
                    found.set(lower, str);
            }
            if (value && typeof value === "object")
                walk(value, depth + 1);
        }
    };
    walk(json, 0);
    for (const key of MESSAGE_ID_KEYS) {
        const value = found.get(key);
        if (value)
            return value;
    }
    return null;
}

// ── Execution ───────────────────────────────────────────────────────────────

export async function executeProtocolRequest(
    config: SmsProviderConfig,
    input: ProtocolSendInput,
    opts: { dryRun?: boolean } = {},
): Promise<ProtocolResult> {
    const secrets = collectSecrets(config);
    const fail = (error: string, statusCode = 0, attempts = 1): ProtocolResult => ({
        ok: false,
        statusCode,
        providerMessageId: null,
        error: redactSecrets(error, secrets),
        attempts,
    });
    const isPattern = !!input.pattern || !!input.templateId;
    const endpoint = isPattern
        ? (config.patternSupport?.enabled
            ? (config.patternSupport.endpointUrl || config.patternEndpointUrl || config.endpointUrl)
            : (config.patternEndpointUrl || config.endpointUrl))
        : config.endpointUrl;
    if (!endpoint)
        return fail("Provider endpoint URL is not configured.");

    let built: BuiltRequest;
    try {
        built = buildProtocolRequest(config, input, endpoint);
    }
    catch (e: any) {
        return fail(String(e?.message || "Could not build the provider request."));
    }

    if (opts.dryRun)
        return { ok: true, statusCode: 0, providerMessageId: null, attempts: 0 };

    try {
        const validated = await validateOutboundUrl(built.url.toString(), { allowInsecureHttp: config.allowInsecureHttp });
        const res = await safeFetch(validated, {
            method: built.method,
            headers: built.headers,
            body: built.body,
            timeoutMs: config.timeoutMs,
        });
        let json: unknown = null;
        if (res.bodyText && /^\s*[[{]/.test(res.bodyText)) {
            try {
                json = JSON.parse(res.bodyText);
            }
            catch {
                json = null;
            }
        }
        if (!(res.statusCode >= 200 && res.statusCode < 300)) {
            const snippet = res.bodyText.slice(0, 240).trim();
            return fail(`Provider returned HTTP ${res.statusCode}${snippet ? `: ${snippet}` : ""}`, res.statusCode);
        }
        const rule = isPattern && config.patternSupport?.successRule ? config.patternSupport.successRule : config.successRule;
        const ruleRes = evaluateSuccessRule(rule, {
            statusCode: res.statusCode,
            bodyText: res.bodyText,
            json,
        });
        if (!ruleRes.ok) {
            const snippet = res.bodyText.slice(0, 200).trim();
            return fail(`${ruleRes.error || "Provider response did not match the success rule."}${snippet ? ` Response: ${snippet}` : ""}`, res.statusCode);
        }
        return {
            ok: true,
            statusCode: res.statusCode,
            providerMessageId: extractProviderMessageId(json),
            attempts: 1,
        };
    }
    catch (e: any) {
        return fail(String(e?.message || "Provider request failed."));
    }
}
