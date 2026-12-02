import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, translate, validLocale, type Locale } from "./i18n";
import { getLanguages, getDefaultLanguage, getLanguageStringMap, type Language } from "./languages";
import { getFallbacks } from "./language-access";
// Two distinct notions live here and must not be conflated:
//
// * UI locale  — the admin/interface language ("en" | "fa"), chosen by the
//                cookie and used by `translate()`.
// * Content language — which set of posts/terms is being browsed, chosen by the
//                URL prefix (/fa/…); `force_lang` is the related stored setting.
//
// They usually match, but the UI can stay English while reading Persian
// content, so each has its own accessor.

export function getLocale() { return validLocale(cookies().get(LOCALE_COOKIE)?.value); }

// Per-locale cache of admin-authored "Strings translations" overrides. It is
// primed once per request by the site layout (async), so the synchronous
// getTranslator used throughout the component tree can apply them. A cold
// cache simply means no overrides — never a crash.
const stringCache = new Map<string, Record<string, string>>();

export async function primeStringOverrides(): Promise<void> {
  const locale = getLocale();
  try {
    stringCache.set(locale, await getStringOverrides());
  } catch { /* database not ready */ }
}

function interpolate(base: string, values?: Record<string, string | number>): string {
  return values ? base.replace(/\{(\w+)\}/g, (t, k) => (values[k] == null ? t : String(values[k]))) : base;
}

export function getTranslator() {
  const locale = getLocale();
  const overrides = stringCache.get(locale) || {};
  return (text: string, values?: Record<string, string | number>) => {
    const override = overrides[text];
    return override ? interpolate(override, values) : translate(locale, text, values);
  };
}

export const LANG_HEADER = "x-rm-content-language";

// The middleware resolves the URL prefix once and passes it down; when absent
// (direct server render in tests) fall back to the default language.
export async function getContentLanguage(): Promise<string> {
  try {
    const fromHeader = headers().get(LANG_HEADER);
    if (fromHeader) return fromHeader;
  } catch { /* outside a request scope */ }
  const def = await getDefaultLanguage();
  return def?.slug || "en";
}

// The path of the current request with any language prefix removed, so the
// layout can build a switcher link for the same page in another language.
// Next exposes the resolved pathname to server components through this header.
export function getCurrentPath(): string {
  try {
    const h = headers();
    return h.get("x-rm-path") || h.get("x-invoke-path") || "/";
  } catch {
    return "/";
  }
}

export async function getContentLanguageObject(): Promise<Language | null> {
  const slug = await getContentLanguage();
  const all = await getLanguages(false);
  return all.find((l) => l.slug === slug) || (await getDefaultLanguage());
}

export async function getContentIsRtl(): Promise<boolean> {
  const lang = await getContentLanguageObject();
  return !!lang && Number(lang.is_rtl) === 1;
}

// Build a URL for a path in a given content language, honoring hide_default.
export { localizedPath } from "./languages";

// Per-language UI string overrides. The interface locale maps to a language
// row by slug when one exists. When a string is missing in the chosen language,
// the language's fallback chain is consulted in order before the source text
// is shown.
export async function getStringOverrides(): Promise<Record<string, string>> {
  const locale = getLocale();
  const all = await getLanguages(false);
  const match = all.find((l) => l.slug === locale || l.locale.toLowerCase().startsWith(`${locale}_`) || l.locale === locale);
  if (!match) return {};
  const primary = await getLanguageStringMap(match.id);
  let fallbackSlugs: string[] = [];
  try {
    fallbackSlugs = await getFallbacks(match.id);
  } catch { /* table may not exist yet */ }
  if (!fallbackSlugs.length) return primary;
  // Layer fallbacks underneath the primary map: earlier entries win, primary
  // always wins over any fallback.
  const merged: Record<string, string> = {};
  for (const slug of [...fallbackSlugs].reverse()) {
    const fb = all.find((l) => l.slug === slug);
    if (!fb) continue;
    const map = await getLanguageStringMap(fb.id);
    for (const [k, v] of Object.entries(map)) if (v && v.trim()) merged[k] = v;
  }
  return { ...merged, ...primary };
}

export type { Locale };
