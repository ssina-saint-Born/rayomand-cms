import { getDb } from "@/lib/db";
import { getLocale, getTranslator } from "@/lib/i18n-server";
import { translate, type Locale } from "@/lib/i18n";

export const ASSEMBLY_PHRASE_LOCALES = ["en", "fa"] as const;
export const ASSEMBLY_PHRASE_KEY_MAX = 160;
export const ASSEMBLY_PHRASE_VALUE_MAX = 2000;

export type AssemblyPhraseLocale = (typeof ASSEMBLY_PHRASE_LOCALES)[number];
export type AssemblyPhraseMap = Record<string, string>;

export interface AssemblyPhrase {
  id: number;
  locale: AssemblyPhraseLocale;
  key: string;
  value: string;
}

export class AssemblyPhraseValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssemblyPhraseValidationError";
  }
}

export function parseAssemblyPhraseLocale(value: unknown): AssemblyPhraseLocale {
  if (value === "en" || value === "fa") return value;
  throw new AssemblyPhraseValidationError("Locale must be en or fa.");
}

export function validateAssemblyPhraseKey(value: unknown): string {
  if (typeof value !== "string") throw new AssemblyPhraseValidationError("Phrase key is required.");
  if (value.length > ASSEMBLY_PHRASE_KEY_MAX) {
    throw new AssemblyPhraseValidationError(`Phrase key must be ${ASSEMBLY_PHRASE_KEY_MAX} characters or fewer.`);
  }
  const key = value.trim();
  if (!key) throw new AssemblyPhraseValidationError("Phrase key is required.");
  if (key.includes("\0")) throw new AssemblyPhraseValidationError("Phrase key contains invalid characters.");
  return key;
}

export function validateAssemblyPhraseValue(value: unknown): string {
  if (typeof value !== "string") throw new AssemblyPhraseValidationError("Phrase value is required.");
  if (value.length > ASSEMBLY_PHRASE_VALUE_MAX) {
    throw new AssemblyPhraseValidationError(`Phrase value must be ${ASSEMBLY_PHRASE_VALUE_MAX} characters or fewer.`);
  }
  const phrase = value.trim();
  if (!phrase) throw new AssemblyPhraseValidationError("Phrase value is required.");
  if (phrase.includes("\0")) throw new AssemblyPhraseValidationError("Phrase value contains invalid characters.");
  return phrase;
}

function fromRow(row: Record<string, any>): AssemblyPhrase {
  return {
    id: Number(row.id),
    locale: parseAssemblyPhraseLocale(row.language),
    key: String(row.phrase_key),
    value: String(row.phrase_value),
  };
}

export async function listAssemblyPhrases(locale: AssemblyPhraseLocale): Promise<AssemblyPhrase[]> {
  const language = parseAssemblyPhraseLocale(locale);
  const rows = await getDb().many(
    "SELECT id,language,phrase_key,phrase_value FROM ry_assembly_phrases WHERE language=$1 ORDER BY phrase_key ASC,id ASC",
    language,
  );
  return rows.map(fromRow);
}

export async function getAssemblyPhraseMap(locale: AssemblyPhraseLocale): Promise<AssemblyPhraseMap> {
  const phrases = await listAssemblyPhrases(locale);
  const result: AssemblyPhraseMap = {};
  for (const phrase of phrases) result[phrase.key] = phrase.value;
  return result;
}

export async function saveAssemblyPhrase(
  locale: AssemblyPhraseLocale,
  key: string,
  value: string,
): Promise<AssemblyPhrase> {
  const language = parseAssemblyPhraseLocale(locale);
  const phraseKey = validateAssemblyPhraseKey(key);
  const phraseValue = validateAssemblyPhraseValue(value);
  const row = await getDb().one(
    `INSERT INTO ry_assembly_phrases (language,phrase_key,phrase_value) VALUES ($1,$2,$3)
     ON CONFLICT (language,phrase_key) DO UPDATE SET phrase_value=EXCLUDED.phrase_value
     RETURNING id,language,phrase_key,phrase_value`,
    language,
    phraseKey,
    phraseValue,
  );
  return fromRow(row);
}

export async function deleteAssemblyPhrase(locale: AssemblyPhraseLocale, key: string): Promise<boolean> {
  const language = parseAssemblyPhraseLocale(locale);
  const phraseKey = validateAssemblyPhraseKey(key);
  const result = await getDb().execute(
    "DELETE FROM ry_assembly_phrases WHERE language=$1 AND phrase_key=$2",
    language,
    phraseKey,
  );
  return result.changes > 0;
}

function interpolate(base: string, values?: Record<string, string | number>): string {
  return values
    ? base.replace(/\{(\w+)\}/g, (token, key) => values[key] == null ? token : String(values[key]))
    : base;
}

/**
 * Assembly-only translator. Native phrase overrides are layered over the
 * existing interface translator; the global translation tables are untouched.
 * Passing an already-loaded map lets a server layout render and hydrate from
 * the same snapshot without querying the phrase table twice.
 */
export async function getAssemblyTranslator(
  locale?: AssemblyPhraseLocale,
  phrases?: AssemblyPhraseMap,
): Promise<(text: string, values?: Record<string, string | number>) => string> {
  const activeLocale: Locale = locale ? parseAssemblyPhraseLocale(locale) : getLocale();
  const overrides = phrases ?? await getAssemblyPhraseMap(activeLocale);
  let useCurrentInterfaceFallback = !locale;
  if (locale) {
    try { useCurrentInterfaceFallback = locale === getLocale(); } catch { /* explicit-locale use outside a request */ }
  }
  const fallback = useCurrentInterfaceFallback
    ? getTranslator()
    : (text: string) => translate(activeLocale, text);

  return (text: string, values?: Record<string, string | number>) => {
    const override = Object.prototype.hasOwnProperty.call(overrides, text) ? overrides[text] : "";
    return interpolate(override && override.trim() ? override : fallback(text), values);
  };
}
