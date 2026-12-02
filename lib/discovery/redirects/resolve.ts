import { safeDiscoveryPattern } from "./patterns";

export interface DiscoveryRoutingRule {
  id: number;
  origin: string;
  target: string;
  format: "exact" | "regex";
  status_code: number;
  query_policy: "preserve" | "drop" | "append";
  append_query: string;
  lang: string;
  priority: number;
}

export interface DiscoveryRoutingMap {
  version: number;
  enabled: boolean;
  origin: string;
  default_language: string;
  languages: string[];
  rules: DiscoveryRoutingRule[];
}

export interface DiscoveryRedirectDecision {
  status: number;
  location?: string;
  rule_id?: number;
}

const PROTECTED_PREFIXES = ["/api", "/studio", "/auth", "/login", "/logout", "/account", "/basket", "/purchase", "/files", "/downloads", "/_next"];

export function normalizeDiscoveryPath(value: string): string {
  if (typeof value !== "string" || /[\u0000-\u001f\\]/.test(value)) return "/";
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { return "/"; }
  if (!decoded.startsWith("/")) decoded = `/${decoded}`;
  const segments: string[] = [];
  for (const segment of decoded.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.map(encodeURIComponent).join("/")}` || "/";
}

function isProtected(path: string): boolean {
  const normalized = normalizeDiscoveryPath(path);
  return PROTECTED_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`));
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0" || host === "::1") return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^127\./.test(host) || /^0\./.test(host)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  return false;
}

export function validateDiscoveryTarget(target: string): { ok: boolean; reason?: string } {
  if (!target || /[\u0000-\u001f\\]/.test(target)) return { ok: false, reason: "Invalid redirect target." };
  if (target.startsWith("//")) return { ok: false, reason: "Protocol-relative targets are not allowed." };
  if (target.startsWith("/")) {
    if (isProtected(target)) return { ok: false, reason: "Protected routes cannot be redirect targets." };
    return { ok: true };
  }
  let url: URL;
  try { url = new URL(target); } catch { return { ok: false, reason: "Invalid redirect target." }; }
  if (!['http:', 'https:'].includes(url.protocol)) return { ok: false, reason: "Only HTTP(S) redirect targets are supported." };
  if (url.username || url.password) return { ok: false, reason: "Credentials are not allowed in redirect targets." };
  if (isPrivateHost(url.hostname)) return { ok: false, reason: "Private network targets are not allowed." };
  return { ok: true };
}

const MAX_PATTERN_LENGTH = 512;
let nativeMatcher: ((pattern: string) => RegExp | null) | null = null;

export function compileDiscoveryPattern(pattern: string): RegExp | null {
  if (pattern.length > 512 || !pattern.startsWith("`") || !pattern.endsWith("`")) return null;
  const source = pattern.slice(1, -1);
  if (!source || /\(\?(?:[=!]|<[=!])/.test(source) || /\\[1-9]/.test(source)) return null;
  try { return safeDiscoveryPattern(source, "i"); } catch { return null; }
}

function localizedTarget(target: string, lang: string, map: DiscoveryRoutingMap): string {
  if (!lang || /^https?:\/\//i.test(target)) return target;
  const url = new URL(target, "https://rayomand.invalid");
  const segments = url.pathname.split("/").filter(Boolean);
  const leadingLanguage = segments[0] && map.languages.includes(segments[0]) ? segments.shift() : undefined;
  let path = `/${segments.join("/")}`;
  if (lang !== map.default_language) path = `/${lang}${path === "/" ? "" : path}`;
  else if (leadingLanguage && leadingLanguage !== lang) path = `/${leadingLanguage}${path === "/" ? "" : path}`;
  return `${path}${url.search}${url.hash}`;
}

function targetWithQuery(target: string, originalQuery: string, rule: DiscoveryRoutingRule): string {
  const url = new URL(target, "https://rayomand.invalid");
  const original = new URLSearchParams(originalQuery);
  if (rule.query_policy === "preserve") {
    for (const [key, value] of original) if (!url.searchParams.has(key)) url.searchParams.append(key, value);
  } else if (rule.query_policy === "append") {
    const appended = new URLSearchParams(rule.append_query.replace(/^\?/, ""));
    for (const [key, value] of appended) url.searchParams.append(key, value);
    for (const [key, value] of original) url.searchParams.append(key, value);
  }
  const query = url.searchParams.toString();
  if (/^https?:\/\//i.test(target)) return `${url.origin}${url.pathname}${query ? `?${query}` : ""}${url.hash}`;
  return `${url.pathname}${query ? `?${query}` : ""}${url.hash}`;
}

function absoluteTarget(target: string, origin: string): string {
  if (/^https?:\/\//i.test(target)) return target;
  return new URL(target, origin).toString();
}

export function resolveDiscoveryRedirect(
  inputPath: string,
  originalQuery: string,
  lang: string,
  map: DiscoveryRoutingMap,
  origin: string,
): DiscoveryRedirectDecision | null {
  if (!map.enabled || !map.rules.length || !origin || inputPath.length > 4096) return null;
  const path = normalizeDiscoveryPath(inputPath);
  const candidates = [path];
  const alternate = path.endsWith("/") && path !== "/" ? path.slice(0, -1) : `${path}/`;
  candidates.push(alternate);
  const lookupPath = candidates.find((candidate) => !isProtected(candidate)) ?? path;
  const visited = new Set<string>();
  let currentPath = lookupPath;
  let currentQuery = originalQuery;
  let currentLang = lang || map.default_language;

  for (let depth = 0; depth < 5; depth++) {
    const visitKey = `${currentPath}?${currentQuery}`;
    if (visited.has(visitKey)) return null;
    visited.add(visitKey);
    const eligible = map.rules.filter((rule) => !rule.lang || rule.lang === currentLang);
    let matched: DiscoveryRoutingRule | undefined;
    let replacementTarget = "";
    let matchedValue = "";
    for (const candidate of [currentPath, currentPath.endsWith("/") && currentPath !== "/" ? currentPath.slice(0, -1) : `${currentPath}/`]) {
      matched = eligible.find((rule) => rule.format === "exact" && normalizeDiscoveryPath(rule.origin) === candidate);
      if (matched) { matchedValue = candidate; break; }
    }
    if (!matched) {
      for (const rule of eligible) {
        if (rule.format !== "regex") continue;
        const expression = compileDiscoveryPattern(rule.origin);
        if (!expression) continue;
        const match = expression.exec(currentPath);
        if (!match) continue;
        matched = rule;
        matchedValue = match[0];
        replacementTarget = rule.target.replace(/\$(\d+)/g, (_whole, index: string) => match[Number(index)] ?? "");
        break;
      }
    }
    if (!matched) return null;
    const configuredTarget = matched.format === "regex" ? replacementTarget : matched.target;
    const validation = validateDiscoveryTarget(configuredTarget);
    if (!validation.ok) return null;
    const withQuery = targetWithQuery(configuredTarget, currentQuery, matched);
    const localized = localizedTarget(withQuery, currentLang, map);
    const nextAbsolute = absoluteTarget(localized, origin);
    let nextUrl: URL;
    try { nextUrl = new URL(nextAbsolute); } catch { return null; }
    if (matched.status_code === 410 || matched.status_code === 451) return { status: matched.status_code, rule_id: matched.id };
    if (nextUrl.origin !== new URL(origin).origin) return { status: matched.status_code, location: nextUrl.toString(), rule_id: matched.id };
    const nextPath = normalizeDiscoveryPath(nextUrl.pathname);
    if (isProtected(nextPath)) return null;
    if (nextPath === currentPath && nextUrl.search === (currentQuery ? `?${currentQuery}` : "")) return null;
    currentPath = nextPath;
    currentQuery = nextUrl.search.replace(/^\?/, "");
    currentLang = nextUrl.pathname.split("/").filter(Boolean)[0] && map.languages.includes(nextUrl.pathname.split("/").filter(Boolean)[0])
      ? nextUrl.pathname.split("/").filter(Boolean)[0]
      : currentLang;
    if (depth === 4 || !map.rules.some((rule) => (!rule.lang || rule.lang === currentLang) && (rule.format === "exact" ? normalizeDiscoveryPath(rule.origin) === currentPath : compileDiscoveryPattern(rule.origin)?.test(currentPath)))) {
      return { status: matched.status_code, location: nextUrl.toString(), rule_id: matched.id };
    }
    if (matchedValue === currentPath) return null;
  }
  return null;
}
