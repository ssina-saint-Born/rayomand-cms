import { getDb, now, withTransaction } from "../db";
import { deleteOption, getAllOptions, setOption } from "../options";
import { parseJson } from "../shop/core";
import {
  invalidateConfigCache,
  invalidateEntityTypeCache,
} from "../cache";
import { invalidateLanguageCache } from "../languages";
import { entityTypeForTable, isKnownEntityType, resolveBundleEntityType } from "./entityTypes";
import { FIELD_TYPES, fieldTypeDef, isMultipleField } from "./fieldTypes";
import { listViews, staticViewFields, validateView, type ViewDefinition, type ViewFieldDefinition } from "./views";
import { isWorkflowStateInUse } from "./workflows";

// Portable configuration manifests deliberately use machine names and language
// slugs, never installation-specific row ids. Only the snapshot table's numeric
// id identifies the stored snapshot itself.

import { parseAccessRules } from "./access";
import { validateLayoutInput, validateLayoutRegions, type LayoutRegion } from "./layouts";

export const CONFIG_MANIFEST_FORMAT = "noma.modeling-config";
export const CONFIG_MANIFEST_VERSION = 1;
export const REDACTED_VALUE = "[REDACTED]";

const MANIFEST_SECTIONS = [
  "options", "languages", "language_strings", "language_fallbacks", "slug_translations",
  "content_types", "fields", "workflows", "views", "layouts", "bundles",
] as const;
type ManifestSection = (typeof MANIFEST_SECTIONS)[number];
type JsonRecord = Record<string, unknown>;
type LocalizedLabel = { label: string; labels?: Record<string, string> };
type ImportMode = "merge" | "sync";

export interface ConfigLanguage {
  name: string;
  slug: string;
  locale: string;
  is_rtl: boolean;
  flag_code: string;
  position: number;
  active: boolean;
  created_at?: string;
}

export interface ConfigLanguageString {
  language_slug: string;
  context: string;
  source: string;
  translation: string;
}

export interface ConfigLanguageFallback {
  language_slug: string;
  fallback_slug: string;
  position: number;
}

export interface ConfigSlugTranslation {
  language_slug: string;
  kind: string;
  source: string;
  translation: string;
}

export interface ConfigContentType extends LocalizedLabel {
  machine_name: string;
  description: string;
  base_type: "post" | "page" | "custom";
  entity_type: string;
  workflow: string | null;
  access: Record<string, unknown>;
  position: number;
  created_at?: string;
}

export interface ConfigField extends LocalizedLabel {
  content_type: string;
  machine_name: string;
  description: string;
  field_type: string;
  cardinality: number;
  required: boolean;
  settings: Record<string, unknown>;
  access: Record<string, unknown>;
  position: number;
  created_at?: string;
}

export interface ConfigWorkflowState extends LocalizedLabel {
  state: string;
  weight: number;
  published: boolean;
}

export interface ConfigWorkflowTransition extends LocalizedLabel {
  from_state: string;
  to_state: string;
  weight: number;
  min_role: string;
}

export interface ConfigWorkflow extends LocalizedLabel {
  machine_name: string;
  initial_state: string;
  states: ConfigWorkflowState[];
  transitions: ConfigWorkflowTransition[];
  created_at?: string;
}

export interface ConfigView extends ViewDefinition, LocalizedLabel {
  labels?: Record<string, string>;
  created_at?: string;
  updated_at?: string;
}

export interface ConfigLayout {
  machine_name: string;
  label: string;
  description: string;
  regions: LayoutRegion[];
}

export interface ConfigBundle {
  entity_table: "posts" | "products" | "media";
  entity_id: number;
  entity_type: string;
  content_type: string;
  created_at?: string;
}

export interface RedactionSummary {
  count: number;
  paths: string[];
}

export interface ConfigManifest {
  format: typeof CONFIG_MANIFEST_FORMAT;
  version: typeof CONFIG_MANIFEST_VERSION;
  exported_at: string;
  options: Record<string, string>;
  languages: ConfigLanguage[];
  language_strings: ConfigLanguageString[];
  language_fallbacks: ConfigLanguageFallback[];
  slug_translations: ConfigSlugTranslation[];
  content_types: ConfigContentType[];
  fields: ConfigField[];
  workflows: ConfigWorkflow[];
  views: ConfigView[];
  layouts: ConfigLayout[];
  bundles: ConfigBundle[];
  redaction?: RedactionSummary;
}

export interface ManifestSummary {
  options: number;
  languages: number;
  translations: number;
  fallbacks: number;
  slugTranslations: number;
  contentTypes: number;
  fields: number;
  workflows: number;
  states: number;
  transitions: number;
  views: number;
  layouts: number;
  bundles: number;
  localizedLabels: number;
  redacted: number;
}

export interface SnapshotRecord {
  id: number;
  label: string;
  data: ConfigManifest;
  created_at: string;
  summary?: ManifestSummary;
  redaction?: RedactionSummary;
}

export interface Changelist {
  created: string[];
  updated: string[];
  deleted: string[];
}

export interface ConfigDiffEntry {
  path: string;
  kind: "created" | "updated" | "deleted";
  before?: unknown;
  after?: unknown;
}

export interface ConfigOperation {
  order: number;
  section: ManifestSection;
  action: "create" | "update" | "delete" | "preserve";
  key: string;
  dependsOn: string[];
}

export interface ImportPlan {
  mode: ImportMode;
  dryRun: boolean;
  valid: boolean;
  operations: ConfigOperation[];
  diff: ConfigDiffEntry[];
  summary: ManifestSummary;
  redactions: RedactionSummary;
  preservedSecrets: string[];
  warnings: string[];
}

export interface CompareResult {
  current: Changelist;
  snapshot: Changelist;
  diff: ConfigDiffEntry[];
  summary: ManifestSummary;
  currentSummary: ManifestSummary;
  redaction: RedactionSummary;
  multilingual: {
    languages: number;
    translations: number;
    fallbacks: number;
    localizedLabels: number;
    slugs: Array<{ slug: string; locale: string; rtl: boolean; active: boolean }>;
  };
}

export interface ImportOptions {
  dryRun?: boolean;
  mode?: ImportMode;
}

export interface ImportResult extends ImportPlan {
  applied: Changelist;
  snapshot?: number;
}

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSafeKeys(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeKeys(item, pathJoin(path, index)));
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new ConfigValidationError(`${path} contains an unsafe key.`);
    }
    assertSafeKeys(value[key], pathJoin(path, key));
  }
}

function object(value: unknown, path: string): JsonRecord {
  if (!isRecord(value)) throw new ConfigValidationError(`${path} must be an object.`);
  // Imported JSON is re-serialized into the database, so every nested key is
  // checked: a `__proto__` entry deep inside a settings blob is as dangerous as
  // a top-level one.
  assertSafeKeys(value, path);
  return value;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new ConfigValidationError(`${path} must be an array.`);
  return value;
}

function text(value: unknown, path: string, max = 1000): string {
  if (typeof value !== "string") throw new ConfigValidationError(`${path} must be a string.`);
  const clean = value.trim();
  if (!clean || clean.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(clean)) {
    throw new ConfigValidationError(`${path} is invalid or too long.`);
  }
  return clean;
}

function optionalText(value: unknown, path: string, max = 1000): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" && value.trim() === "") return "";
  return text(value, path, max);
}

function integer(value: unknown, path: string, min = 0): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > 1_000_000) {
    throw new ConfigValidationError(`${path} must be an integer.`);
  }
  return number;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1 || value === "0" || value === "1") return Number(value) === 1;
  throw new ConfigValidationError(`${path} must be true or false.`);
}

function machine(value: unknown, path: string): string {
  const name = text(value, path, 64);
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new ConfigValidationError(`${path} is not a valid machine name.`);
  return name;
}

function languageSlug(value: unknown, path: string): string {
  const slug = text(value, path, 64);
  if (!/^[a-z]{2,3}$/.test(slug)) throw new ConfigValidationError(`${path} is not a valid language slug.`);
  return slug;
}

function jsonRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value === "string") {
    try { value = JSON.parse(value); }
    catch { throw new ConfigValidationError(`${path} must contain valid JSON.`); }
  }
  const result = object(value, path);
  return Object.fromEntries(Object.entries(result));
}

function unique<T>(items: T[], key: (item: T) => string, path: string): T[] {
  const seen = new Set<string>();
  for (const item of items) {
    const id = key(item);
    if (seen.has(id)) throw new ConfigValidationError(`${path} contains a duplicate entry.`);
    seen.add(id);
  }
  return items;
}

function assertAccessRules(access: Record<string, unknown>, path: string): void {
  if (!parseAccessRules(access).valid) {
    throw new ConfigValidationError(`${path} contains invalid access rules.`);
  }
}

function byName<T>(items: T[], key: (item: T) => string): Map<string, T> {
  return new Map(items.map((item) => [key(item), item]));
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

function same(left: unknown, right: unknown): boolean {
  return stable(left) === stable(right);
}

function pathJoin(path: string, key: string | number): string {
  return path ? `${path}.${key}` : String(key);
}

function localeMatches(slug: string, languages: ConfigLanguage[]): boolean {
  const lang = languages.find((item) => item.slug === slug);
  if (lang) return true;
  const base = slug.toLowerCase().split(/[-_]/)[0];
  return languages.some((item) => item.slug === base || item.locale.toLowerCase().split(/[-_]/)[0] === base);
}

function normalizeLabel(
  input: JsonRecord,
  path: string,
  preferredLanguage: string,
): LocalizedLabel {
  const rawLabels = input.labels === undefined ? undefined : object(input.labels, `${path}.labels`);
  let labels: Record<string, string> | undefined;
  if (rawLabels) {
    labels = {};
    for (const [locale, value] of Object.entries(rawLabels)) {
      if (!/^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/.test(locale)) {
        throw new ConfigValidationError(`${path}.labels contains an invalid locale.`);
      }
      labels[locale] = text(value, `${path}.labels.${locale}`, 500);
    }
  }
  let base = input.label;
  if (isRecord(base)) {
    labels = { ...(labels || {}) };
    for (const [locale, value] of Object.entries(base)) labels[locale] = text(value, `${path}.label.${locale}`, 500);
    base = undefined;
  }
  const label = base === undefined
    ? labels?.[preferredLanguage] || Object.values(labels || {})[0] || ""
    : text(base, `${path}.label`, 500);
  if (!label) throw new ConfigValidationError(`${path}.label is required.`);
  return labels && Object.keys(labels).length ? { label, labels } : { label };
}

function normalizeOptions(value: unknown): Record<string, string> {
  const input = object(value, "options");
  const options: Record<string, string> = {};
  for (const [name, raw] of Object.entries(input)) {
    if (!name || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new ConfigValidationError("options contains an invalid name.");
    }
    if (typeof raw === "string") options[name] = raw;
    else if (typeof raw === "number" && Number.isFinite(raw)) options[name] = String(raw);
    else if (typeof raw === "boolean") options[name] = String(raw);
    else if (raw === null) options[name] = "";
    else if (isRecord(raw) || Array.isArray(raw)) options[name] = JSON.stringify(raw);
    else throw new ConfigValidationError(`options.${name} has an unsupported value.`);
  }
  return options;
}

function normalizeLanguages(value: unknown): ConfigLanguage[] {
  const items = array(value, "languages").map((raw, index) => {
    const item = object(raw, `languages.${index}`);
    return {
      name: text(item.name, `languages.${index}.name`, 160),
      slug: languageSlug(item.slug, `languages.${index}.slug`),
      locale: text(item.locale, `languages.${index}.locale`, 80),
      is_rtl: boolean(item.is_rtl, `languages.${index}.is_rtl`),
      flag_code: optionalText(item.flag_code, `languages.${index}.flag_code`, 16),
      position: integer(item.position, `languages.${index}.position`, -1000),
      active: item.active === undefined ? true : boolean(item.active, `languages.${index}.active`),
      ...(item.created_at === undefined ? {} : { created_at: text(item.created_at, `languages.${index}.created_at`, 80) }),
    };
  });
  unique(items, (item) => item.slug, "languages");
  return items.sort((a, b) => a.position - b.position || a.slug.localeCompare(b.slug));
}

function normalizeLanguageStrings(value: unknown): ConfigLanguageString[] {
  const items = array(value, "language_strings").map((raw, index) => {
    const item = object(raw, `language_strings.${index}`);
    const translation = typeof item.translation === "string" ? item.translation : "";
    if (translation.length > 20_000) throw new ConfigValidationError(`language_strings.${index}.translation is too long.`);
    return {
      language_slug: languageSlug(item.language_slug, `language_strings.${index}.language_slug`),
      context: optionalText(item.context, `language_strings.${index}.context`, 500),
      source: text(item.source, `language_strings.${index}.source`, 1000),
      translation,
    };
  });
  unique(items, (item) => `${item.language_slug}\u0000${item.context}\u0000${item.source}`, "language_strings");
  return items.sort((a, b) => stable([a.language_slug, a.context, a.source]).localeCompare(stable([b.language_slug, b.context, b.source])));
}

function normalizeFallbacks(value: unknown): ConfigLanguageFallback[] {
  const items = array(value, "language_fallbacks").map((raw, index) => {
    const item = object(raw, `language_fallbacks.${index}`);
    return {
      language_slug: languageSlug(item.language_slug, `language_fallbacks.${index}.language_slug`),
      fallback_slug: languageSlug(item.fallback_slug, `language_fallbacks.${index}.fallback_slug`),
      position: integer(item.position, `language_fallbacks.${index}.position`, -1000),
    };
  });
  unique(items, (item) => `${item.language_slug}\u0000${item.fallback_slug}`, "language_fallbacks");
  return items.sort((a, b) => a.language_slug.localeCompare(b.language_slug) || a.position - b.position || a.fallback_slug.localeCompare(b.fallback_slug));
}

function normalizeSlugTranslations(value: unknown): ConfigSlugTranslation[] {
  const items = array(value, "slug_translations").map((raw, index) => {
    const item = object(raw, `slug_translations.${index}`);
    return {
      language_slug: languageSlug(item.language_slug, `slug_translations.${index}.language_slug`),
      kind: text(item.kind, `slug_translations.${index}.kind`, 100),
      source: text(item.source, `slug_translations.${index}.source`, 500),
      translation: optionalText(item.translation, `slug_translations.${index}.translation`, 500),
    };
  });
  unique(items, (item) => `${item.language_slug}\u0000${item.kind}\u0000${item.source}`, "slug_translations");
  return items.sort((a, b) => stable([a.language_slug, a.kind, a.source]).localeCompare(stable([b.language_slug, b.kind, b.source])));
}

function normalizeContentTypes(value: unknown, preferred: string): ConfigContentType[] {
  const items = array(value, "content_types").map((raw, index) => {
    const item = object(raw, `content_types.${index}`);
    const entityType = text(item.entity_type, `content_types.${index}.entity_type`, 64);
    if (!isKnownEntityType(entityType)) throw new ConfigValidationError(`content_types.${index}.entity_type is unknown.`);
    const baseType = text(item.base_type, `content_types.${index}.base_type`, 64);
    if (baseType !== "post" && baseType !== "page" && baseType !== "custom") throw new ConfigValidationError(`content_types.${index}.base_type is invalid.`);
    const access = jsonRecord(item.access ?? {}, `content_types.${index}.access`);
    assertAccessRules(access, `content_types.${index}.access`);
    return {
      machine_name: machine(item.machine_name, `content_types.${index}.machine_name`),
      ...normalizeLabel(item, `content_types.${index}`, preferred),
      description: optionalText(item.description, `content_types.${index}.description`),
      base_type: baseType as ConfigContentType["base_type"],
      entity_type: entityType,
      workflow: item.workflow === null || item.workflow === undefined || item.workflow === ""
        ? null : machine(item.workflow, `content_types.${index}.workflow`),
      access,
      position: integer(item.position, `content_types.${index}.position`, -1000),
      ...(item.created_at === undefined ? {} : { created_at: text(item.created_at, `content_types.${index}.created_at`, 80) }),
    };
  });
  unique(items, (item) => item.machine_name, "content_types");
  return items.sort((a, b) => a.position - b.position || a.machine_name.localeCompare(b.machine_name));
}

function normalizeFields(value: unknown, preferred: string): ConfigField[] {
  const items = array(value, "fields").map((raw, index) => {
    const item = object(raw, `fields.${index}`);
    const fieldType = text(item.field_type, `fields.${index}.field_type`, 64);
    if (!FIELD_TYPES.some((type) => type.id === fieldType)) throw new ConfigValidationError(`fields.${index}.field_type is unknown.`);
    const cardinality = Number(item.cardinality);
    if (!Number.isSafeInteger(cardinality) || cardinality === 0 || cardinality < -1) {
      throw new ConfigValidationError(`fields.${index}.cardinality must be -1 or a positive integer.`);
    }
    if ((!fieldTypeDef(fieldType).multiple && cardinality !== 1) || (fieldTypeDef(fieldType).multiple && !isMultipleField(cardinality) && cardinality !== 1)) {
      throw new ConfigValidationError(`fields.${index}.cardinality is invalid for a single-value field type.`);
    }
    const settings = jsonRecord(item.settings ?? {}, `fields.${index}.settings`);
    const access = jsonRecord(item.access ?? settings.access ?? {}, `fields.${index}.access`);
    assertAccessRules(access, `fields.${index}.access`);
    settings.access = access;
    return {
      content_type: machine(item.content_type, `fields.${index}.content_type`),
      machine_name: machine(item.machine_name, `fields.${index}.machine_name`),
      ...normalizeLabel(item, `fields.${index}`, preferred),
      description: optionalText(item.description, `fields.${index}.description`),
      field_type: fieldType,
      cardinality,
      required: boolean(item.required, `fields.${index}.required`),
      settings,
      access,
      position: integer(item.position, `fields.${index}.position`, -1000),
      ...(item.created_at === undefined ? {} : { created_at: text(item.created_at, `fields.${index}.created_at`, 80) }),
    };
  });
  unique(items, (item) => `${item.content_type}\u0000${item.machine_name}`, "fields");
  return items.sort((a, b) => a.content_type.localeCompare(b.content_type) || a.position - b.position || a.machine_name.localeCompare(b.machine_name));
}

function normalizeWorkflows(value: unknown, preferred: string): ConfigWorkflow[] {
  const roles = new Set(["contributor", "author", "editor", "administrator"]);
  const items = array(value, "workflows").map((raw, index) => {
    const item = object(raw, `workflows.${index}`);
    const states = array(item.states, `workflows.${index}.states`).map((stateRaw, stateIndex) => {
      const state = object(stateRaw, `workflows.${index}.states.${stateIndex}`);
      const name = text(state.state, `workflows.${index}.states.${stateIndex}.state`, 64);
      if (!/^[a-z0-9_]+$/.test(name)) throw new ConfigValidationError(`workflows.${index}.states.${stateIndex}.state is invalid.`);
      return {
        state: name,
        ...normalizeLabel(state, `workflows.${index}.states.${stateIndex}`, preferred),
        weight: integer(state.weight, `workflows.${index}.states.${stateIndex}.weight`, -1000),
        published: boolean(state.published, `workflows.${index}.states.${stateIndex}.published`),
      };
    });
    unique(states, (state) => state.state, `workflows.${index}.states`);
    const stateNames = new Set(states.map((state) => state.state));
    const initial = text(item.initial_state, `workflows.${index}.initial_state`, 64);
    if (!stateNames.has(initial)) throw new ConfigValidationError(`workflows.${index}.initial_state does not exist.`);
    const transitions = array(item.transitions, `workflows.${index}.transitions`).map((transitionRaw, transitionIndex) => {
      const transition = object(transitionRaw, `workflows.${index}.transitions.${transitionIndex}`);
      const from = text(transition.from_state, `workflows.${index}.transitions.${transitionIndex}.from_state`, 64);
      const to = text(transition.to_state, `workflows.${index}.transitions.${transitionIndex}.to_state`, 64);
      if (!stateNames.has(from) || !stateNames.has(to) || from === to) {
        throw new ConfigValidationError(`workflows.${index}.transitions.${transitionIndex} references invalid states.`);
      }
      const role = text(transition.min_role, `workflows.${index}.transitions.${transitionIndex}.min_role`, 64);
      if (!roles.has(role)) throw new ConfigValidationError(`workflows.${index}.transitions.${transitionIndex}.min_role is invalid.`);
      return {
        from_state: from,
        to_state: to,
        ...normalizeLabel(transition, `workflows.${index}.transitions.${transitionIndex}`, preferred),
        weight: integer(transition.weight, `workflows.${index}.transitions.${transitionIndex}.weight`, -1000),
        min_role: role,
      };
    });
    unique(transitions, (transition) => `${transition.from_state}\u0000${transition.to_state}`, `workflows.${index}.transitions`);
    states.sort((a, b) => a.weight - b.weight || a.state.localeCompare(b.state));
    transitions.sort((a, b) => a.weight - b.weight || stable([a.from_state, a.to_state]).localeCompare(stable([b.from_state, b.to_state])));
    return {
      machine_name: machine(item.machine_name, `workflows.${index}.machine_name`),
      ...normalizeLabel(item, `workflows.${index}`, preferred),
      initial_state: initial,
      states,
      transitions,
      ...(item.created_at === undefined ? {} : { created_at: text(item.created_at, `workflows.${index}.created_at`, 80) }),
    };
  });
  unique(items, (item) => item.machine_name, "workflows");
  return items.sort((a, b) => a.machine_name.localeCompare(b.machine_name));
}

function customCatalog(manifest: Pick<ConfigManifest, "content_types" | "fields" | "bundles">, base: string): ViewFieldDefinition[] {
  const usedTypes = new Set(manifest.bundles.filter((bundle) => bundle.entity_table === base).map((bundle) => bundle.content_type));
  const types = new Map(manifest.content_types.map((item) => [item.machine_name, item]));
  const compatible = manifest.fields.filter((field) => {
    const type = types.get(field.content_type);
    return !!type && (usedTypes.has(type.machine_name) || resolveBundleEntityType(type).table === base);
  });
  const machineCounts = new Map<string, number>();
  for (const field of compatible) {
    machineCounts.set(field.machine_name, (machineCounts.get(field.machine_name) || 0) + 1);
  }
  const custom: ViewFieldDefinition[] = [];
  for (const field of compatible) {
    const type = types.get(field.content_type)!;
    const valueType = field.field_type === "integer" || field.field_type === "entity_reference" || field.field_type === "media_reference"
      ? "integer" : field.field_type === "decimal" ? "decimal" : field.field_type === "boolean" ? "boolean" : field.field_type === "datetime" ? "datetime" : "text";
    const definition: ViewFieldDefinition = {
      field: `field.${type.machine_name}.${field.machine_name}`,
      machine_name: field.machine_name,
      content_type_machine: type.machine_name,
      label: field.label,
      kind: "custom",
      valueType,
      multiple: field.cardinality === -1 || field.cardinality > 1,
      content_types: [type.label || type.machine_name],
      access: field.access,
    };
    custom.push(definition);
    if (machineCounts.get(field.machine_name) === 1) custom.push({ ...definition, field: `field.${field.machine_name}` });
  }
  return [...staticViewFields(base as "posts" | "products" | "media"), ...custom];
}

function normalizeViews(value: unknown, preferred: string, model: Pick<ConfigManifest, "content_types" | "fields" | "bundles">): ConfigView[] {
  const items = array(value, "views").map((raw, index) => {
    const item = object(raw, `views.${index}`);
    const localized = normalizeLabel(item, `views.${index}`, preferred);
    const candidate = { ...item, ...localized };
    const base = typeof item.base === "string" ? item.base : "posts";
    if (base !== "posts" && base !== "products" && base !== "media") {
      throw new ConfigValidationError(`views.${index}.base is unsupported.`);
    }
    const check = validateView(candidate, customCatalog(model, base));
    if (!check.ok) throw new ConfigValidationError(`views.${index} has an invalid field, filter, sort, display or pager definition.`);
    return { ...check.value, ...localized, ...(item.created_at === undefined ? {} : { created_at: text(item.created_at, `views.${index}.created_at`, 80) }), ...(item.updated_at === undefined ? {} : { updated_at: text(item.updated_at, `views.${index}.updated_at`, 80) }) };
  });
  unique(items, (item) => item.machine_name, "views");
  return items.sort((a, b) => a.machine_name.localeCompare(b.machine_name));
}

function normalizeLayouts(value: unknown): ConfigLayout[] {
  const items = array(value, "layouts").map((raw, index) => {
    const item = object(raw, `layouts.${index}`);
    const check = validateLayoutInput(item);
    if (!check.ok) throw new ConfigValidationError(`layouts.${index} is invalid: ${check.errors[0]}`);
    return {
      machine_name: check.machine_name,
      label: check.label,
      description: check.description,
      regions: check.regions,
    };
  });
  unique(items, (item) => item.machine_name, "layouts");
  return items.sort((a, b) => a.machine_name.localeCompare(b.machine_name));
}

function normalizeBundles(value: unknown): ConfigBundle[] {
  const items = array(value, "bundles").map((raw, index) => {
    const item = object(raw, `bundles.${index}`);
    const table = text(item.entity_table, `bundles.${index}.entity_table`, 64);
    if (table !== "posts" && table !== "products" && table !== "media") throw new ConfigValidationError(`bundles.${index}.entity_table is unsupported.`);
    return {
      entity_table: table as ConfigBundle["entity_table"],
      entity_id: integer(item.entity_id, `bundles.${index}.entity_id`, 1),
      entity_type: optionalText(item.entity_type, `bundles.${index}.entity_type`, 64),
      content_type: machine(item.content_type, `bundles.${index}.content_type`),
      ...(item.created_at === undefined ? {} : { created_at: text(item.created_at, `bundles.${index}.created_at`, 80) }),
    };
  });
  unique(items, (item) => `${item.entity_table}\u0000${item.entity_id}`, "bundles");
  return items.sort((a, b) => a.entity_table.localeCompare(b.entity_table) || a.entity_id - b.entity_id);
}

/** Normalize a v1 manifest. Stored legacy snapshots are normalized separately. */
export function normalizeManifest(input: unknown): ConfigManifest {
  const root = object(input, "manifest");
  if (root.format !== CONFIG_MANIFEST_FORMAT || root.version !== CONFIG_MANIFEST_VERSION) {
    throw new ConfigValidationError("Unsupported configuration manifest format or version.");
  }
  for (const section of MANIFEST_SECTIONS) {
    // "layouts" was added after v1 shipped; older v1 manifests and the legacy
    // snapshot shape omit it, so they default to [] instead of failing.
    if (section === "layouts") continue;
    if (!(section in root)) throw new ConfigValidationError(`manifest.${section} is required.`);
  }
  const options = normalizeOptions(root.options);
  const preferred = options.default_language || "en";
  const exportedAt = text(root.exported_at, "manifest.exported_at", 80);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(exportedAt) || Number.isNaN(Date.parse(exportedAt))) {
    throw new ConfigValidationError("manifest.exported_at is not a timestamp.");
  }
  const languages = normalizeLanguages(root.languages);
  const contentTypes = normalizeContentTypes(root.content_types, preferred);
  const fields = normalizeFields(root.fields, preferred);
  const workflows = normalizeWorkflows(root.workflows, preferred);
  const layouts = normalizeLayouts(root.layouts ?? []);
  const bundles = normalizeBundles(root.bundles);
  const views = normalizeViews(root.views, preferred, { content_types: contentTypes, fields, bundles });
  return {
    format: CONFIG_MANIFEST_FORMAT,
    version: CONFIG_MANIFEST_VERSION,
    exported_at: exportedAt,
    options,
    languages,
    language_strings: normalizeLanguageStrings(root.language_strings),
    language_fallbacks: normalizeFallbacks(root.language_fallbacks),
    slug_translations: normalizeSlugTranslations(root.slug_translations),
    content_types: contentTypes,
    fields,
    workflows,
    views,
    layouts,
    bundles,
  };
}

function normalizeLegacy(input: unknown): ConfigManifest {
  const legacy = object(input, "manifest");
  const options = normalizeOptions(legacy.options || {});
  const preferred = options.default_language || "en";
  const workflowsInput = Array.isArray(legacy.workflows) ? legacy.workflows : [];
  const workflowNames = new Map<string, string>();
  for (const raw of workflowsInput) {
    if (isRecord(raw) && raw.id !== undefined && typeof raw.machine_name === "string") workflowNames.set(String(raw.id), raw.machine_name);
  }
  const contentTypes: unknown[] = [];
  const fields: unknown[] = [];
  const bundles = isRecord(legacy.bundles) ? legacy.bundles : {};
  for (const [name, raw] of Object.entries(bundles)) {
    if (!isRecord(raw)) continue;
    const workflow = typeof raw.workflow_id === "number" ? workflowNames.get(String(raw.workflow_id)) : raw.workflow;
    if ((raw.workflow_id !== null && raw.workflow_id !== undefined) && !workflow) throw new ConfigValidationError(`Legacy content type '${name}' references a missing workflow.`);
    contentTypes.push({
      machine_name: raw.machine_name || name,
      label: raw.label || name,
      description: raw.description || "",
      base_type: raw.base_type || "custom",
      entity_type: raw.entity_type || "custom",
      workflow: workflow || null,
      access: raw.access || {},
      position: Number(raw.position || 0),
      created_at: raw.created_at,
    });
    for (const field of Array.isArray(raw.fields) ? raw.fields : []) {
      if (!isRecord(field)) continue;
      fields.push({ ...field, content_type: raw.machine_name || name });
    }
  }
  return normalizeManifest({
    format: CONFIG_MANIFEST_FORMAT,
    version: CONFIG_MANIFEST_VERSION,
    exported_at: now(),
    options,
    languages: [],
    language_strings: [],
    language_fallbacks: [],
    slug_translations: [],
    content_types: contentTypes,
    fields,
    workflows: workflowsInput,
    views: [],
    layouts: [],
    bundles: [],
  });
}

export function normalizeStoredManifest(input: unknown): ConfigManifest {
  if (isRecord(input) && input.format === CONFIG_MANIFEST_FORMAT) return normalizeManifest(input);
  if (!isRecord(input) || !["options", "bundles", "workflows"].some((key) => key in input)) {
    throw new ConfigValidationError("The stored snapshot has an unsupported shape.");
  }
  return normalizeLegacy(input);
}

// Secret values never leave the server. JSON stored inside option/settings
// strings is inspected recursively, as are URL userinfo/query values, PEM
// private keys and Basic/Bearer authorization values.
const SECRET_WORDS = new Set(["token", "secret", "password", "passwd", "pwd", "pass", "credential", "credentials", "username", "authorization", "key"]);

export function isSecretKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word) => SECRET_WORDS.has(word));
}

function jsonContainer(value: string): unknown | undefined {
  const clean = value.trim();
  if (!clean.startsWith("{") && !clean.startsWith("[")) return undefined;
  try {
    const parsed = JSON.parse(clean);
    return isRecord(parsed) || Array.isArray(parsed) ? parsed : undefined;
  } catch { return undefined; }
}

function decoded(value: string): string {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function isRedactedMarker(value: string): boolean {
  return decoded(value) === REDACTED_VALUE;
}

type SecretSpanKind = "pem" | "userinfo" | "query" | "authorization";
interface SecretSpan {
  start: number;
  end: number;
  kind: SecretSpanKind;
}

const SPAN_PRIORITY: Record<SecretSpanKind, number> = { pem: 0, userinfo: 1, query: 2, authorization: 3 };

/** Locate every credential independently, including several URLs in one string. */
function credentialSpans(value: string, markersOnly = false): SecretSpan[] {
  const spans: SecretSpan[] = [];
  if (!markersOnly) {
    const blocks: SecretSpan[] = [];
    for (const match of value.matchAll(/-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/gi)) {
      blocks.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, kind: "pem" });
    }
    spans.push(...blocks);
    // Incomplete or mismatched PEM data must not escape redaction merely
    // because it has no complete block match.
    for (const match of value.matchAll(/-----BEGIN [^-]*PRIVATE KEY-----/gi)) {
      const start = match.index ?? 0;
      if (!blocks.some((block) => block.start <= start && start < block.end)) {
        spans.push({ start, end: value.length, kind: "pem" });
      }
    }
  }
  // Stop before another scheme so adjacent URLs are checked separately even
  // when no whitespace separates them.
  for (const match of value.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s<>"']*?(?=$|[\s<>"']|[a-z][a-z0-9+.-]*:\/\/)/gi)) {
    const token = match[0];
    const schemeEnd = token.indexOf("://") + 3;
    const remainder = token.slice(schemeEnd);
    const boundary = remainder.search(/[/?#]/);
    const authority = boundary < 0 ? remainder : remainder.slice(0, boundary);
    const at = authority.lastIndexOf("@");
    if (at < 0) continue;
    const start = (match.index ?? 0) + schemeEnd;
    const end = start + at;
    if (isRedactedMarker(value.slice(start, end)) === markersOnly) {
      spans.push({ start, end, kind: "userinfo" });
    }
  }
  for (const match of value.matchAll(/([?&])([^=&#\s]+)=([^&#\s]*)/g)) {
    const rawKey = match[2];
    const rawValue = match[3];
    if (!isSecretKey(decoded(rawKey)) || !rawValue) continue;
    if (isRedactedMarker(rawValue) === markersOnly) {
      spans.push({ start: (match.index ?? 0) + match[1].length + rawKey.length + 1, end: (match.index ?? 0) + match[0].length, kind: "query" });
    }
  }
  for (const match of value.matchAll(/\b(Basic|Bearer)[ \t]+([^\s,;]+)/gi)) {
    const rawValue = match[2];
    if (isRedactedMarker(rawValue) === markersOnly) {
      spans.push({ start: (match.index ?? 0) + match[0].length - rawValue.length, end: (match.index ?? 0) + match[0].length, kind: "authorization" });
    }
  }
  spans.sort((left, right) => left.start - right.start || right.end - left.end || SPAN_PRIORITY[left.kind] - SPAN_PRIORITY[right.kind]);
  const result: SecretSpan[] = [];
  let coveredUntil = -1;
  for (const span of spans) {
    if (span.start < coveredUntil) continue;
    const previous = result[result.length - 1];
    if (previous && previous.start === span.start && previous.end === span.end) continue;
    result.push(span);
    coveredUntil = Math.max(coveredUntil, span.end);
  }
  return result;
}

interface RedactedSecretSpan extends SecretSpan {
  position: number;
  live: string;
}

function redactStringWithSpans(value: string): { value: string; spans: RedactedSecretSpan[] } {
  const spans = credentialSpans(value);
  let result = "";
  let cursor = 0;
  const redacted: RedactedSecretSpan[] = [];
  for (const span of spans) {
    result += value.slice(cursor, span.start);
    const position = result.length;
    result += REDACTED_VALUE;
    redacted.push({ ...span, position, live: value.slice(span.start, span.end) });
    cursor = span.end;
  }
  result += value.slice(cursor);
  return { value: result, spans: redacted };
}

function redactString(value: string, path: string, paths: string[]): string {
  const parsed = jsonContainer(value);
  if (parsed !== undefined) {
    const result = redactInternal(parsed, path, paths);
    return same(parsed, result) ? value : JSON.stringify(result);
  }
  const redacted = redactStringWithSpans(value);
  if (redacted.spans.length) paths.push(path);
  return redacted.value;
}

function redactInternal(value: unknown, path: string, paths: string[]): unknown {
  if (typeof value === "string") return redactString(value, path, paths);
  if (Array.isArray(value)) return value.map((item, index) => redactInternal(item, pathJoin(path, index), paths));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const itemPath = pathJoin(path, key);
      if (isSecretKey(key)) {
        paths.push(itemPath);
        return [key, REDACTED_VALUE];
      }
      return [key, redactInternal(item, itemPath, paths)];
    }));
  }
  return value;
}

export function redactSecrets<T>(input: T): { value: T; paths: string[] } {
  const paths: string[] = [];
  const value = redactInternal(input, "", paths) as T;
  return { value, paths: [...new Set(paths)] };
}

function assertSafeString(value: string, path: string): void {
  const parsed = jsonContainer(value);
  if (parsed !== undefined) { assertNoRawSecrets(parsed, path); return; }
  const spans = credentialSpans(value);
  if (!spans.length) return;
  if (spans.some((span) => span.kind === "userinfo")) {
    throw new ConfigValidationError(`${path} contains credentials in a URL.`);
  }
  if (spans.some((span) => span.kind === "query")) {
    throw new ConfigValidationError(`${path} contains a raw credential in a URL.`);
  }
  throw new ConfigValidationError(`${path} contains a raw credential.`);
}

function isRedactionSummary(value: unknown): boolean {
  if (!isRecord(value) || !Object.keys(value).every((key) => key === "count" || key === "paths")) return false;
  return Number.isSafeInteger(value.count) && Number(value.count) >= 0
    && Array.isArray(value.paths) && value.paths.every((path) => typeof path === "string");
}

export function assertNoRawSecrets(input: unknown, root = "manifest"): void {
  if (typeof input === "string") { assertSafeString(input, root); return; }
  if (Array.isArray(input)) {
    input.forEach((item, index) => assertNoRawSecrets(item, pathJoin(root, index)));
    return;
  }
  if (!isRecord(input)) return;
  for (const [key, value] of Object.entries(input)) {
    if (root === "manifest" && key === "redaction" && isRedactionSummary(value)) continue;
    const path = pathJoin(root, key);
    if (isSecretKey(key)) {
      const empty = value === "" || value === null || value === undefined;
      if (!empty && value !== REDACTED_VALUE) throw new ConfigValidationError(`${path} contains a raw credential; use ${REDACTED_VALUE}.`);
    } else assertNoRawSecrets(value, path);
  }
}

export function redactManifest(input: ConfigManifest): ConfigManifest {
  const { value, paths } = redactSecrets(input);
  return { ...value, redaction: { count: paths.length, paths } };
}

function itemIdentityTuple(item: unknown): unknown[] | undefined {
  if (!isRecord(item)) return undefined;
  if (item.content_type !== undefined && item.machine_name !== undefined) return ["field", item.content_type, item.machine_name];
  if (item.machine_name !== undefined) return ["machine_name", item.machine_name];
  if (item.slug !== undefined) return ["language", item.slug];
  if (item.state !== undefined) return ["state", item.state];
  if (item.from_state !== undefined && item.to_state !== undefined) return ["transition", item.from_state, item.to_state];
  if (item.language_slug !== undefined && item.context !== undefined && item.source !== undefined) return ["language_string", item.language_slug, item.context, item.source];
  if (item.language_slug !== undefined && item.fallback_slug !== undefined) return ["fallback", item.language_slug, item.fallback_slug];
  if (item.language_slug !== undefined && item.kind !== undefined && item.source !== undefined) return ["slug_translation", item.language_slug, item.kind, item.source];
  if (item.entity_table !== undefined && item.entity_id !== undefined) return ["bundle", item.entity_table, item.entity_id];
  if (item.field !== undefined) return ["view_field", item.field];
  return undefined;
}

function itemIdentity(item: unknown): string | undefined {
  const tuple = itemIdentityTuple(item);
  return tuple ? JSON.stringify(tuple) : undefined;
}

const OMIT = Symbol("omit-redacted-value");

function hasRedactedMarker(value: string): boolean {
  return value.includes(REDACTED_VALUE) || /%5BREDACTED%5D/i.test(value);
}

function matchRedactedTemplate(incoming: string, template: string, spans: RedactedSecretSpan[]): string | undefined {
  let source = 0;
  let target = 0;
  let result = "";
  for (const span of spans) {
    const literal = template.slice(target, span.position);
    if (!incoming.startsWith(literal, source)) return undefined;
    result += literal;
    source += literal.length;
    target = span.position;
    if (incoming.startsWith(REDACTED_VALUE, source)) {
      source += REDACTED_VALUE.length;
    } else {
      const encoded = incoming.slice(source).match(/^%5BREDACTED%5D/i);
      if (!encoded) return undefined;
      source += encoded[0].length;
    }
    result += REDACTED_VALUE;
    target += REDACTED_VALUE.length;
  }
  const suffix = template.slice(target);
  if (!incoming.startsWith(suffix, source) || source + suffix.length !== incoming.length) return undefined;
  return result + suffix;
}

function restoreStringSecrets(current: unknown, incoming: string, path: string, preserved: string[]): string | typeof OMIT {
  const parsed = jsonContainer(incoming);
  if (parsed !== undefined) {
    const live = typeof current === "string" ? jsonContainer(current) : undefined;
    const restored = restoreInternal(live, parsed, path, preserved);
    return restored === OMIT ? OMIT : JSON.stringify(restored);
  }
  if (!hasRedactedMarker(incoming)) return incoming;
  if (typeof current !== "string") return OMIT;
  // Compare against the exact redacted template so a credential cannot move to
  // a different URL, header or surrounding message during import. Encoded
  // markers are accepted only at positions that actually redact a secret.
  const template = redactStringWithSpans(current);
  if (!template.spans.length) {
    return incoming === REDACTED_VALUE || credentialSpans(incoming, true).length ? OMIT : incoming;
  }
  const candidate = matchRedactedTemplate(incoming, template.value, template.spans);
  if (candidate === undefined) return OMIT;
  const markers = credentialSpans(candidate, true);
  const restorations = new Map(template.spans.map((span) => [`${span.position}:${span.kind}`, span]));
  if (template.spans.some((span) => !span.live) || markers.some((span) => !restorations.has(`${span.start}:${span.kind}`))) return OMIT;
  let result = candidate;
  for (const span of [...template.spans].reverse()) {
    result = result.slice(0, span.position) + span.live + result.slice(span.position + REDACTED_VALUE.length);
  }
  preserved.push(path);
  return result;
}

function restoreInternal(current: unknown, incoming: unknown, path: string, preserved: string[]): unknown | typeof OMIT {
  if (isRecord(incoming)) {
    const before = isRecord(current) ? current : {};
    const entries: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(incoming)) {
      const itemPath = pathJoin(path, key);
      if (isSecretKey(key) && value === REDACTED_VALUE) {
        const live = before[key];
        if (live !== undefined && live !== REDACTED_VALUE && live !== null && live !== "") {
          preserved.push(itemPath);
          entries.push([key, live]);
        }
        continue;
      }
      const restored = restoreInternal(before[key], value, itemPath, preserved);
      if (restored !== OMIT) entries.push([key, restored]);
    }
    return Object.fromEntries(entries);
  }
  if (Array.isArray(incoming)) {
    const before = Array.isArray(current) ? current : [];
    const indexed = new Map<string, unknown>();
    before.forEach((item, index) => {
      const identity = itemIdentity(item);
      if (identity) indexed.set(identity, item);
      else indexed.set(JSON.stringify(["index", index]), item);
    });
    return incoming.map((item, index) => {
      const identity = itemIdentity(item) || JSON.stringify(["index", index]);
      const restored = restoreInternal(indexed.get(identity), item, pathJoin(path, index), preserved);
      return restored === OMIT ? null : restored;
    });
  }
  if (typeof incoming === "string") return restoreStringSecrets(current, incoming, path, preserved);
  return incoming;
}

/** Merge [REDACTED] markers with live values without ever returning the result to a caller. */
export function restoreRedactedSecrets<T>(current: T, incoming: T): { value: T; preserved: string[] } {
  const preserved: string[] = [];
  const value = restoreInternal(current, incoming, "", preserved);
  return { value: (value === OMIT ? undefined : value) as T, preserved: [...new Set(preserved)] };
}

/** Internal identities are JSON tuples; only operator-facing paths are flattened. */
function diffIdentity(item: unknown): string | undefined {
  return itemIdentityTuple(item)?.slice(1).map((part) => String(part).replace(/[%.:]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)).join(".");
}

function diffInternal(before: unknown, after: unknown, path: string, out: ConfigDiffEntry[]): void {
  if (same(before, after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const beforeIds = before.map(itemIdentity);
    const afterIds = after.map(itemIdentity);
    if (before.length && after.length && beforeIds.every(Boolean) && afterIds.every(Boolean)) {
      const left = new Map(before.map((item, index) => [beforeIds[index]!, item]));
      const right = new Map(after.map((item, index) => [afterIds[index]!, item]));
      const keys = [...new Set([...left.keys(), ...right.keys()])].sort();
      if (stable(beforeIds) !== stable(afterIds)) out.push({ path, kind: "updated", before, after });
      for (const key of keys) {
        const child = pathJoin(path, diffIdentity(left.get(key) ?? right.get(key)) || key);
        if (!left.has(key)) out.push({ path: child, kind: "created", after: right.get(key) });
        else if (!right.has(key)) out.push({ path: child, kind: "deleted", before: left.get(key) });
        else diffInternal(left.get(key), right.get(key), child, out);
      }
      return;
    }
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index++) {
      const child = pathJoin(path, index);
      if (index >= before.length) out.push({ path: child, kind: "created", after: after[index] });
      else if (index >= after.length) out.push({ path: child, kind: "deleted", before: before[index] });
      else diffInternal(before[index], after[index], child, out);
    }
    return;
  }
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      const child = pathJoin(path, key);
      if (!(key in before)) out.push({ path: child, kind: "created", after: after[key] });
      else if (!(key in after)) out.push({ path: child, kind: "deleted", before: before[key] });
      else diffInternal(before[key], after[key], child, out);
    }
    return;
  }
  if (typeof before === "string" && typeof after === "string") {
    const left = jsonContainer(before);
    const right = jsonContainer(after);
    if (left !== undefined && right !== undefined) { diffInternal(left, right, path, out); return; }
  }
  out.push({ path, kind: "updated", before, after });
}

export function diffManifests(currentInput: ConfigManifest, targetInput: ConfigManifest): ConfigDiffEntry[] {
  const current = redactManifest(currentInput);
  const target = redactManifest(targetInput);
  const diff: ConfigDiffEntry[] = [];
  for (const section of MANIFEST_SECTIONS) diffInternal(current[section], target[section], section, diff);
  return diff;
}

function changelist(diff: ConfigDiffEntry[]): Changelist {
  return {
    created: diff.filter((entry) => entry.kind === "created").map((entry) => entry.path),
    updated: diff.filter((entry) => entry.kind === "updated").map((entry) => entry.path),
    deleted: diff.filter((entry) => entry.kind === "deleted").map((entry) => entry.path),
  };
}

export function summarizeManifest(manifest: ConfigManifest): ManifestSummary {
  const localizedLabels = [
    ...manifest.content_types, ...manifest.fields, ...manifest.workflows, ...manifest.views,
    ...manifest.workflows.flatMap((workflow) => workflow.states),
    ...manifest.workflows.flatMap((workflow) => workflow.transitions),
  ].filter((item) => item.labels && Object.keys(item.labels).length).length;
  return {
    options: Object.keys(manifest.options).length,
    languages: manifest.languages.length,
    translations: manifest.language_strings.length,
    fallbacks: manifest.language_fallbacks.length,
    slugTranslations: manifest.slug_translations.length,
    contentTypes: manifest.content_types.length,
    fields: manifest.fields.length,
    workflows: manifest.workflows.length,
    states: manifest.workflows.reduce((sum, workflow) => sum + workflow.states.length, 0),
    transitions: manifest.workflows.reduce((sum, workflow) => sum + workflow.transitions.length, 0),
    views: manifest.views.length,
    layouts: manifest.layouts.length,
    bundles: manifest.bundles.length,
    localizedLabels,
    redacted: manifest.redaction?.count || 0,
  };
}

export function compareManifests(currentInput: ConfigManifest, targetInput: ConfigManifest): CompareResult {
  const current = redactManifest(currentInput);
  const target = redactManifest(targetInput);
  const diff = diffManifests(current, target);
  const reverse = diff.map((entry) => ({ ...entry, kind: entry.kind === "created" ? "deleted" as const : entry.kind === "deleted" ? "created" as const : "updated" as const }));
  return {
    current: changelist(diff),
    snapshot: changelist(reverse),
    diff,
    summary: summarizeManifest(target),
    currentSummary: summarizeManifest(current),
    redaction: target.redaction || { count: 0, paths: [] },
    multilingual: {
      languages: target.languages.length,
      translations: target.language_strings.length,
      fallbacks: target.language_fallbacks.length,
      localizedLabels: summarizeManifest(target).localizedLabels,
      slugs: target.languages.map((language) => ({ slug: language.slug, locale: language.locale, rtl: language.is_rtl, active: language.active })),
    },
  };
}

const PLAN_SECTIONS: ManifestSection[] = ["languages", "options", "workflows", "content_types", "fields", "views", "layouts", "bundles", "language_strings", "language_fallbacks", "slug_translations"];

function listKey(section: ManifestSection, item: unknown): string {
  if (section === "options") return "";
  if (section === "fields") return `${(item as ConfigField).content_type}.${(item as ConfigField).machine_name}`;
  if (section === "language_strings") {
    const value = item as ConfigLanguageString;
    return `${value.language_slug} / ${value.context || "general"} / ${value.source}`;
  }
  if (section === "language_fallbacks") {
    const value = item as ConfigLanguageFallback;
    return `${value.language_slug} -> ${value.fallback_slug}`;
  }
  if (section === "slug_translations") {
    const value = item as ConfigSlugTranslation;
    return `${value.language_slug} / ${value.kind} / ${value.source}`;
  }
  if (section === "bundles") {
    const value = item as ConfigBundle;
    return `${value.entity_table} #${value.entity_id}`;
  }
  if (section === "languages") return (item as ConfigLanguage).slug;
  return (item as { machine_name: string }).machine_name;
}

const LANGUAGE_METADATA_SECTIONS: ReadonlySet<ManifestSection> = new Set([
  "language_strings", "language_fallbacks", "slug_translations",
]);

// Options that make the installation itself work. A portable manifest carries
// content architecture, not the running site's identity, theme state or
// runtime credentials, so omitting one from a sync must never delete it.
const PROTECTED_SYSTEM_OPTIONS: ReadonlySet<string> = new Set([
  // core site / auth / i18n / setup
  "site_title", "site_url", "admin_email", "users_can_register", "default_role",
  "default_language", "force_lang", "hide_default", "browser_detect", "media_support",
  "multilingual_wizard_done", "privacy_page_id",
  // theme and frontend state
  "theme", "theme_engine", "theme_packs", "theme_licenses", "active_frontend",
  "theme_vendor_base", "theme_install_fingerprint",
  // runtime / subsystem settings
  "shop_settings", "downloads_settings", "sms_settings",
]);
const PROTECTED_SYSTEM_OPTION_PREFIXES = ["access_", "shop_cart_coupon_", "sms_"] as const;

export function isProtectedSystemOption(name: string): boolean {
  if (PROTECTED_SYSTEM_OPTIONS.has(name)) return true;
  if (PROTECTED_SYSTEM_OPTION_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
  // Secret-bearing keys are withheld from exports, so a redacted manifest that
  // omits one says nothing about whether the live credential should go away.
  return isSecretKey(name);
}

export function buildImportPlan(currentInput: ConfigManifest, targetInput: ConfigManifest, mode: ImportMode = "merge", preservedSecrets: string[] = []): ImportPlan {
  if (mode !== "merge" && mode !== "sync") throw new ConfigValidationError("Import mode must be merge or sync.");
  const current = redactManifest(currentInput);
  const target = redactManifest(targetInput);
  const operations: ConfigOperation[] = [];
  const add = (section: ManifestSection, action: ConfigOperation["action"], key: string, dependsOn: string[] = []) => {
    operations.push({ order: operations.length + 1, section, action, key, dependsOn });
  };
  const removals = new Map<ManifestSection, string[]>();
  const remove = (section: ManifestSection, key: string) => {
    removals.set(section, [...(removals.get(section) || []), key]);
  };
  for (const section of PLAN_SECTIONS) {
    if (section === "options") {
      const before = current.options;
      const after = target.options;
      for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
        if (!(key in after)) {
          if (mode === "sync") {
            if (isProtectedSystemOption(key)) add(section, "preserve", key);
            else remove(section, key);
          }
        }
        else if (!(key in before)) add(section, "create", key);
        else if (!same(before[key], after[key])) add(section, "update", key);
      }
      continue;
    }
    const beforeItems = current[section] as unknown[];
    const afterItems = target[section] as unknown[];
    const before = new Map(beforeItems.map((item) => [listKey(section, item), item]));
    const after = new Map(afterItems.map((item) => [listKey(section, item), item]));
    for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
      if (!after.has(key)) {
        if (mode !== "sync") continue;
        // Omitting a translation never deletes it: multilingual content is
        // additive, so the plan reports it as preserved instead of removed.
        if (LANGUAGE_METADATA_SECTIONS.has(section)) add(section, "preserve", key);
        else remove(section, key);
        continue;
      }
      if (!before.has(key)) { add(section, "create", key, dependencyKeys(section, after.get(key))); continue; }
      if (!same(before.get(key), after.get(key))) add(section, "update", key, dependencyKeys(section, after.get(key)));
    }
  }
  // Deletions run after every create/update, children before parents, so a
  // consumer is never removed while the thing it depends on is still live.
  for (const section of [...PLAN_SECTIONS].reverse()) {
    for (const key of removals.get(section) || []) add(section, "delete", key);
  }
  const diff = diffManifests(current, target);
  const protectedOptionsRetained = mode === "sync"
    && Object.keys(current.options).some((name) => !(name in target.options) && isProtectedSystemOption(name));
  return {
    mode,
    dryRun: true,
    valid: true,
    operations,
    diff,
    summary: summarizeManifest(target),
    redactions: target.redaction || { count: 0, paths: [] },
    preservedSecrets,
    warnings: [
      ...(mode === "merge" && diff.some((entry) => entry.kind === "deleted") ? ["Merge mode retains active entries omitted by the manifest."] : []),
      ...(diff.some((entry) => entry.kind === "deleted" && /^(language_strings|language_fallbacks|slug_translations)\./.test(entry.path)) ? ["Language metadata omitted by the manifest is preserved."] : []),
      ...(protectedOptionsRetained ? ["Protected system and runtime options omitted by the manifest are retained."] : []),
    ],
  };
}

function dependencyKeys(section: ManifestSection, item: unknown): string[] {
  if (!isRecord(item)) return [];
  if (section === "content_types") return item.workflow ? [`workflows.${String(item.workflow)}`] : [];
  if (section === "fields") return [`content_types.${String(item.content_type)}`];
  if (section === "bundles") return [`content_types.${String(item.content_type)}`];
  if (section === "language_fallbacks") return [...new Set([`languages.${String(item.language_slug)}`, `languages.${String(item.fallback_slug)}`])];
  if (section === "language_strings" || section === "slug_translations") return [`languages.${String(item.language_slug)}`];
  if (section === "views") {
    const tags = [...(Array.isArray(item.fields) ? item.fields : []), ...(Array.isArray(item.filters) ? item.filters : []), ...(Array.isArray(item.sorts) ? item.sorts : [])]
      .map((field) => isRecord(field) && typeof field.field === "string" ? field.field : "")
      .filter((field) => field.startsWith("field."));
    return [...new Set(tags.map((field) => `fields.${field.slice(6)}`))];
  }
  return [];
}

function combinedModel(current: ConfigManifest, target: ConfigManifest, mode: ImportMode): Pick<ConfigManifest, "content_types" | "fields" | "bundles"> {
  if (mode === "sync") return { content_types: target.content_types, fields: target.fields, bundles: target.bundles };
  return {
    content_types: [...new Map([...current.content_types, ...target.content_types].map((item) => [item.machine_name, item])).values()],
    fields: [...new Map([...current.fields, ...target.fields].map((item) => [`${item.content_type}:${item.machine_name}`, item])).values()],
    bundles: [...new Map([...current.bundles, ...target.bundles].map((item) => [`${item.entity_table}:${item.entity_id}`, item])).values()],
  };
}

export function validateManifestDependencies(current: ConfigManifest, target: ConfigManifest, mode: ImportMode = "merge"): void {
  const model = combinedModel(current, target, mode);
  const languages = mode === "sync" ? target.languages : [...new Map([...current.languages, ...target.languages].map((item) => [item.slug, item])).values()];
  const languageNames = new Set(languages.map((item) => item.slug));
  const workflows = byName(mode === "sync" ? target.workflows : [...new Map([...current.workflows, ...target.workflows].map((item) => [item.machine_name, item])).values()], (item) => item.machine_name);
  const contentTypes = byName(model.content_types, (item) => item.machine_name);
  for (const item of target.language_strings) {
    if (!languageNames.has(item.language_slug)) throw new ConfigValidationError(`language_strings references missing language '${item.language_slug}'.`);
  }
  for (const item of target.language_fallbacks) {
    if (!languageNames.has(item.language_slug) || !languageNames.has(item.fallback_slug) || item.language_slug === item.fallback_slug) {
      throw new ConfigValidationError(`language_fallbacks for '${item.language_slug}' references a missing or invalid fallback.`);
    }
  }
  for (const item of target.slug_translations) {
    if (!languageNames.has(item.language_slug)) throw new ConfigValidationError(`slug_translations references missing language '${item.language_slug}'.`);
  }
  for (const item of target.content_types) {
    if (item.workflow && !workflows.has(item.workflow)) throw new ConfigValidationError(`content_types.${item.machine_name} references missing workflow '${item.workflow}'.`);
    for (const locale of Object.keys(item.labels || {})) {
      if (!localeMatches(locale, languages)) throw new ConfigValidationError(`content_types.${item.machine_name} references missing label language '${locale}'.`);
    }
  }
  for (const item of target.fields) {
    if (!contentTypes.has(item.content_type)) throw new ConfigValidationError(`fields.${item.content_type}.${item.machine_name} references a missing content type.`);
    for (const locale of Object.keys(item.labels || {})) {
      if (!localeMatches(locale, languages)) throw new ConfigValidationError(`fields.${item.content_type}.${item.machine_name} references missing label language '${locale}'.`);
    }
  }
  for (const workflow of target.workflows) {
    for (const item of [...workflow.states, ...workflow.transitions]) {
      for (const locale of Object.keys(item.labels || {})) {
        if (!localeMatches(locale, languages)) throw new ConfigValidationError(`workflows.${workflow.machine_name} references missing label language '${locale}'.`);
      }
    }
  }
  for (const view of target.views) {
    for (const locale of Object.keys(view.labels || {})) {
      if (!localeMatches(locale, languages)) throw new ConfigValidationError(`views.${view.machine_name} references missing label language '${locale}'.`);
    }
    const check = validateView(view, customCatalog(model, view.base));
    if (!check.ok) throw new ConfigValidationError(`views.${view.machine_name} has an invalid field, filter, sort, display or pager definition.`);
  }
  for (const layout of target.layouts) {
    const check = validateLayoutInput(layout);
    if (!check.ok) throw new ConfigValidationError(`layouts.${layout.machine_name} has an invalid layout definition.`);
    const regions = validateLayoutRegions(layout.regions);
    if (!regions.ok) throw new ConfigValidationError(`layouts.${layout.machine_name} has invalid regions.`);
  }
  for (const bundle of target.bundles) {
    if (!contentTypes.has(bundle.content_type)) throw new ConfigValidationError(`bundles.${bundle.entity_table}.${bundle.entity_id} references a missing content type.`);
  }
  const defaultLanguage = target.options.default_language;
  if (defaultLanguage && languages.length && !languageNames.has(defaultLanguage)) {
    throw new ConfigValidationError(`options.default_language references missing language '${defaultLanguage}'.`);
  }
  if (mode === "sync") {
    for (const language of current.languages) {
      if (!languageNames.has(language.slug)) throw new ConfigValidationError(`Sync cannot remove language '${language.slug}'; remove it through language administration.`);
    }
  }
}

const MODELING_TRANSLATION_CONTEXTS = [
  "modeling.content_type.", "modeling.field.", "modeling.workflow.", "modeling.workflow_state.", "modeling.workflow_transition.", "modeling.view.",
];

function labelContext(section: ManifestSection, parts: string[]): string | undefined {
  if (section === "content_types") return `modeling.content_type.${parts[0]}`;
  if (section === "fields") return `modeling.field.${parts[0]}.${parts[1]}`;
  if (section === "workflows") return `modeling.workflow.${parts[0]}`;
  return undefined;
}

function attachLabels(manifest: ConfigManifest, rows: ConfigLanguageString[]): ConfigManifest {
  const grouped = new Map<string, Record<string, string>>();
  const generic: ConfigLanguageString[] = [];
  for (const row of rows) {
    if (MODELING_TRANSLATION_CONTEXTS.some((prefix) => row.context.startsWith(prefix)) && row.source === "label") {
      grouped.set(row.context, { ...(grouped.get(row.context) || {}), [row.language_slug]: row.translation });
    } else generic.push(row);
  }
  const labels = (context: string | undefined) => context ? grouped.get(context) : undefined;
  const stateContext = (workflow: string, state: string) => `modeling.workflow_state.${workflow}.${state}`;
  const transitionContext = (workflow: string, from: string, to: string) => `modeling.workflow_transition.${workflow}.${from}.${to}`;
  return {
    ...manifest,
    language_strings: generic,
    content_types: manifest.content_types.map((item) => ({ ...item, ...(labels(labelContext("content_types", [item.machine_name])) ? { labels: labels(labelContext("content_types", [item.machine_name])) } : {}) })),
    fields: manifest.fields.map((item) => ({ ...item, ...(labels(labelContext("fields", [item.content_type, item.machine_name])) ? { labels: labels(labelContext("fields", [item.content_type, item.machine_name])) } : {}) })),
    workflows: manifest.workflows.map((workflow) => ({
      ...workflow,
      ...(labels(labelContext("workflows", [workflow.machine_name])) ? { labels: labels(labelContext("workflows", [workflow.machine_name])) } : {}),
      states: workflow.states.map((state) => ({ ...state, ...(labels(stateContext(workflow.machine_name, state.state)) ? { labels: labels(stateContext(workflow.machine_name, state.state)) } : {}) })),
      transitions: workflow.transitions.map((transition) => ({ ...transition, ...(labels(transitionContext(workflow.machine_name, transition.from_state, transition.to_state)) ? { labels: labels(transitionContext(workflow.machine_name, transition.from_state, transition.to_state)) } : {}) })),
    })),
    views: manifest.views.map((item) => ({ ...item, ...(labels(`modeling.view.${item.machine_name}`) ? { labels: labels(`modeling.view.${item.machine_name}`) } : {}) })),
  };
}

/** Expand localized entity labels into the existing language_strings table. */
export function materializeLabelTranslations(input: ConfigManifest): ConfigManifest {
  const rows = new Map<string, ConfigLanguageString>();
  const add = (context: string, labels: Record<string, string> | undefined) => {
    for (const [language_slug, translation] of Object.entries(labels || {})) rows.set(`${language_slug}\u0000${context}\u0000label`, { language_slug, context, source: "label", translation });
  };
  for (const item of input.content_types) add(`modeling.content_type.${item.machine_name}`, item.labels);
  for (const item of input.fields) add(`modeling.field.${item.content_type}.${item.machine_name}`, item.labels);
  for (const item of input.workflows) {
    add(`modeling.workflow.${item.machine_name}`, item.labels);
    for (const state of item.states) add(`modeling.workflow_state.${item.machine_name}.${state.state}`, state.labels);
    for (const transition of item.transitions) add(`modeling.workflow_transition.${item.machine_name}.${transition.from_state}.${transition.to_state}`, transition.labels);
  }
  for (const item of input.views) add(`modeling.view.${item.machine_name}`, item.labels);
  return {
    ...input,
    language_strings: [...new Map([...input.language_strings, ...rows.values()].map((row) => [`${row.language_slug}\u0000${row.context}\u0000${row.source}`, row])).values()]
      .sort((a, b) => stable([a.language_slug, a.context, a.source]).localeCompare(stable([b.language_slug, b.context, b.source]))),
  };
}

export async function loadActiveConfig(): Promise<ConfigManifest> {
  const db = getDb();
  const options = await getAllOptions();
  const [languageRows, stringRows, fallbackRows, slugRows, contentTypeRows, fieldRows, workflowRows, viewRows, layoutRows, bundleRows] = await Promise.all([
    db.many("SELECT * FROM languages ORDER BY position, id"),
    db.many("SELECT s.language_id,s.context,s.source,s.translation,l.slug AS language_slug FROM language_strings s LEFT JOIN languages l ON l.id=s.language_id ORDER BY s.id"),
    db.many("SELECT f.language_id,f.fallback_slug,f.position,l.slug AS language_slug FROM language_fallbacks f LEFT JOIN languages l ON l.id=f.language_id ORDER BY f.position,f.fallback_slug"),
    db.many("SELECT s.language_id,s.kind,s.source,s.translation,l.slug AS language_slug FROM slug_translations s LEFT JOIN languages l ON l.id=s.language_id ORDER BY s.kind,s.source"),
    db.many("SELECT * FROM model_content_types ORDER BY position,id"),
    db.many("SELECT * FROM model_fields ORDER BY position,id"),
    db.many("SELECT * FROM model_workflows ORDER BY id"),
    listViews(),
    db.many("SELECT machine_name,label,description,regions FROM model_layouts ORDER BY id"),
    db.many("SELECT b.*,c.machine_name AS content_type FROM model_entity_bundles b LEFT JOIN model_content_types c ON c.id=b.content_type_id ORDER BY b.entity_table,b.entity_id"),
  ]);
  if ([...stringRows, ...fallbackRows, ...slugRows].some((row) => !row.language_slug)) throw new ConfigValidationError("Language metadata has orphaned rows.");
  if (bundleRows.some((row) => !row.content_type)) throw new ConfigValidationError("A bundle references a missing content type.");
  const workflowIds = new Map(workflowRows.map((row) => [Number(row.id), String(row.machine_name)]));
  const contentTypeIds = new Map(contentTypeRows.map((row) => [Number(row.id), String(row.machine_name)]));
  const workflowStates = await db.many("SELECT * FROM model_workflow_states ORDER BY weight,id");
  const workflowTransitions = await db.many("SELECT * FROM model_workflow_transitions ORDER BY weight,id");
  if ([...workflowStates, ...workflowTransitions].some((row) => !workflowIds.has(Number(row.workflow_id)))) throw new ConfigValidationError("A workflow has orphaned states or transitions.");
  const manifest: ConfigManifest = {
    format: CONFIG_MANIFEST_FORMAT,
    version: CONFIG_MANIFEST_VERSION,
    exported_at: now(),
    options,
    languages: languageRows.map((row) => ({
      name: String(row.name), slug: String(row.slug), locale: String(row.locale), is_rtl: Number(row.is_rtl) === 1,
      flag_code: String(row.flag_code || ""), position: Number(row.position), active: Number(row.active) === 1, created_at: String(row.created_at),
    })),
    language_strings: stringRows.map((row) => ({ language_slug: String(row.language_slug), context: String(row.context || ""), source: String(row.source), translation: String(row.translation || "") })),
    language_fallbacks: fallbackRows.map((row) => ({ language_slug: String(row.language_slug), fallback_slug: String(row.fallback_slug), position: Number(row.position) })),
    slug_translations: slugRows.map((row) => ({ language_slug: String(row.language_slug), kind: String(row.kind), source: String(row.source), translation: String(row.translation || "") })),
    content_types: contentTypeRows.map((row) => {
      const workflow = row.workflow_id === null || row.workflow_id === undefined ? null : workflowIds.get(Number(row.workflow_id));
      if (row.workflow_id !== null && row.workflow_id !== undefined && !workflow) throw new ConfigValidationError("A content type references a missing workflow.");
      return {
        machine_name: String(row.machine_name), label: String(row.label), description: String(row.description || ""),
        base_type: String(row.base_type || "custom") as ConfigContentType["base_type"], entity_type: String(row.entity_type || "custom"), workflow: workflow || null,
        access: jsonRecord(row.access || {}, "model_content_types.access"), position: Number(row.position), created_at: String(row.created_at),
      };
    }),
    fields: fieldRows.map((row) => {
      const contentType = contentTypeIds.get(Number(row.content_type_id));
      if (!contentType) throw new ConfigValidationError("A field references a missing content type.");
      const settings = jsonRecord(row.settings || {}, "model_fields.settings");
      return {
        content_type: contentType, machine_name: String(row.machine_name), label: String(row.label), description: String(row.description || ""),
        field_type: String(row.field_type), cardinality: Number(row.cardinality), required: Number(row.required) === 1,
        settings, access: jsonRecord(settings.access || {}, "model_fields.settings.access"), position: Number(row.position), created_at: String(row.created_at),
      };
    }),
    workflows: workflowRows.map((row) => {
      const id = Number(row.id);
      return {
        machine_name: String(row.machine_name), label: String(row.label), initial_state: String(row.initial_state), created_at: String(row.created_at),
        states: workflowStates.filter((state) => Number(state.workflow_id) === id).map((state) => ({ state: String(state.state), label: String(state.label), weight: Number(state.weight), published: Number(state.published) === 1 })),
        transitions: workflowTransitions.filter((transition) => Number(transition.workflow_id) === id).map((transition) => ({ from_state: String(transition.from_state), to_state: String(transition.to_state), label: String(transition.label), weight: Number(transition.weight), min_role: String(transition.min_role) })),
      };
    }),
    views: viewRows.map(({ id: _id, ...view }) => ({ ...view, created_at: view.created_at, updated_at: view.updated_at })),
    layouts: layoutRows.map((row) => {
      let regions: unknown;
      try { regions = typeof row.regions === "string" ? JSON.parse(row.regions) : row.regions ?? []; }
      catch { throw new ConfigValidationError(`Layout '${String(row.machine_name)}' has invalid region data.`); }
      return {
        machine_name: String(row.machine_name), label: String(row.label), description: String(row.description || ""),
        regions: Array.isArray(regions) ? regions : [],
      };
    }),
    bundles: bundleRows.map((row) => ({
      entity_table: row.entity_table as ConfigBundle["entity_table"], entity_id: Number(row.entity_id), entity_type: String(row.entity_type || ""),
      content_type: String(row.content_type), created_at: String(row.created_at),
    })),
  };
  return normalizeManifest(attachLabels(manifest, manifest.language_strings));
}

function safeSnapshotLabel(label: string): string {
  const clean = String(label || "").trim();
  if (!clean || clean.length > 160) throw new ConfigValidationError("Snapshot label must be between 1 and 160 characters.");
  return clean;
}

export async function exportSnapshot(label: string): Promise<SnapshotRecord> {
  const data = redactManifest(await loadActiveConfig());
  const result = await getDb().execute(
    "INSERT INTO model_config_snapshots (label,data,created_at) VALUES ($1,$2,$3) RETURNING id",
    safeSnapshotLabel(label), JSON.stringify(data), now(),
  );
  return (await getSnapshot(Number(result.id)))!;
}

export async function getSnapshot(id: number): Promise<SnapshotRecord | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = await getDb().one("SELECT * FROM model_config_snapshots WHERE id=$1", id);
  if (!row) return null;
  let data: ConfigManifest;
  try {
    const stored: unknown = JSON.parse(String(row.data));
    data = redactManifest(normalizeStoredManifest(stored));
  } catch (error) {
    if (error instanceof ConfigValidationError) throw new ConfigValidationError("The stored snapshot is invalid.");
    throw error;
  }
  return {
    id: Number(row.id), label: String(row.label), data, created_at: String(row.created_at),
    summary: summarizeManifest(data), redaction: data.redaction,
  };
}

export async function listSnapshots(): Promise<Array<{ id: number; label: string; created_at: string }>> {
  const rows = await getDb().many("SELECT id,label,created_at FROM model_config_snapshots ORDER BY id DESC");
  return rows.map((row) => ({ id: Number(row.id), label: String(row.label), created_at: String(row.created_at) }));
}

export async function deleteSnapshot(id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ConfigValidationError("Invalid snapshot id.");
  await getDb().execute("DELETE FROM model_config_snapshots WHERE id=$1", id);
}

export async function compareSnapshot(id: number): Promise<CompareResult> {
  const snapshot = await getSnapshot(id);
  if (!snapshot) throw new ConfigValidationError("Snapshot not found.");
  return compareManifests(await loadActiveConfig(), snapshot.data);
}

export async function compareManifest(input: unknown): Promise<CompareResult> {
  const target = normalizeManifest(input);
  return compareManifests(await loadActiveConfig(), materializeLabelTranslations(target));
}

async function validateDatabaseDependencies(target: ConfigManifest, current: ConfigManifest, mode: ImportMode): Promise<void> {
  const db = getDb();
  for (const bundle of target.bundles) {
    const type = entityTypeForTable(bundle.entity_table);
    if (!type.table) throw new ConfigValidationError(`bundles.${bundle.entity_table}.${bundle.entity_id} has no supported entity adapter.`);
    const row = await db.one(`SELECT ${type.idKey} AS k FROM ${type.table} WHERE ${type.idKey}=$1`, bundle.entity_id);
    if (!row) throw new ConfigValidationError(`bundles.${bundle.entity_table}.${bundle.entity_id} references a missing entity.`);
  }
  if (mode !== "sync") return;
  for (const field of current.fields) {
    if (target.fields.some((item) => item.content_type === field.content_type && item.machine_name === field.machine_name)) continue;
    const row = await db.one("SELECT id FROM model_fields WHERE content_type_id=(SELECT id FROM model_content_types WHERE machine_name=$1) AND machine_name=$2", field.content_type, field.machine_name);
    if (!row) continue;
    const values = await db.one("SELECT COUNT(*)::int AS count FROM model_field_values WHERE field_id=$1", Number(row.id));
    if (Number(values?.count || 0) > 0) throw new ConfigValidationError(`Sync cannot remove field '${field.content_type}.${field.machine_name}' because it has stored values.`);
  }
  for (const type of current.content_types) {
    if (target.content_types.some((item) => item.machine_name === type.machine_name)) continue;
    const row = await db.one("SELECT id FROM model_content_types WHERE machine_name=$1", type.machine_name);
    if (!row) continue;
    const values = await db.one("SELECT COUNT(*)::int AS count FROM model_field_values v JOIN model_fields f ON f.id=v.field_id WHERE f.content_type_id=$1", Number(row.id));
    if (Number(values?.count || 0) > 0) throw new ConfigValidationError(`Sync cannot remove content type '${type.machine_name}' because it has stored values.`);
  }
  for (const workflow of current.workflows) {
    const row = await db.one("SELECT id FROM model_workflows WHERE machine_name=$1", workflow.machine_name);
    if (!row) continue;
    const next = target.workflows.find((item) => item.machine_name === workflow.machine_name);
    const targetStates = new Set(next?.states.map((item) => item.state) || []);
    for (const state of workflow.states) {
      if (next && targetStates.has(state.state)) continue;
      if (await isWorkflowStateInUse(db, Number(row.id), state.state)) {
        throw new ConfigValidationError(`Sync cannot remove ${next ? "state" : "workflow"} '${workflow.machine_name}${next ? `.${state.state}` : ""}' because state '${state.state}' is in use.`);
      }
    }
  }
  const targetLayouts = new Set(target.layouts.map((item) => item.machine_name));
  const removedLayouts = current.layouts.filter((layout) => !targetLayouts.has(layout.machine_name));
  if (!removedLayouts.length) return;
  const rows = await db.many("SELECT id,machine_name FROM model_layouts");
  const byName = new Map(rows.map((row) => [String(row.machine_name), Number(row.id)]));
  const removedIds = new Map<number, string>();
  for (const layout of removedLayouts) {
    const id = byName.get(layout.machine_name);
    if (id !== undefined) removedIds.set(id, layout.machine_name);
  }
  if (!removedIds.size) return;
  const removedNames = new Set(removedLayouts.map((layout) => layout.machine_name));
  const posts = await db.many("SELECT id,content FROM posts");
  for (const post of posts) {
    let blocks: unknown;
    try { blocks = JSON.parse(String(post.content || "[]")); }
    catch { continue; }
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!isRecord(block) || !isRecord(block.attrs)) continue;
      if (block.type !== "layout" && block.type !== "section") continue;
      // Same matching semantics as findReferencedLayout: numeric layout_id
      // first, then the layout machine_name attribute.
      const layoutId = Number(block.attrs.layout_id);
      const byId = Number.isInteger(layoutId) && layoutId > 0 ? removedIds.get(layoutId) : undefined;
      const byMachine = typeof block.attrs.machine_name === "string" ? block.attrs.machine_name : "";
      const machine = byMachine && removedNames.has(byMachine) ? byMachine : undefined;
      const referenced = byId || machine;
      if (referenced) {
        throw new ConfigValidationError(`Sync cannot remove layout '${referenced}' because it is referenced by post #${Number(post.id) || "?"}.`);
      }
    }
  }
}

async function upsertManifest(target: ConfigManifest, current: ConfigManifest, mode: ImportMode): Promise<void> {
  const db = getDb();
  const timestamp = now();
  const languageIds = new Map<string, number>();
  for (const language of target.languages) {
    await db.execute(`INSERT INTO languages (name,slug,locale,is_rtl,flag_code,position,active,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(slug) DO UPDATE SET name=EXCLUDED.name,locale=EXCLUDED.locale,is_rtl=EXCLUDED.is_rtl,
      flag_code=EXCLUDED.flag_code,position=EXCLUDED.position,active=EXCLUDED.active`,
    language.name, language.slug, language.locale, language.is_rtl ? 1 : 0, language.flag_code, language.position, language.active ? 1 : 0, language.created_at || timestamp);
    const row = await db.one("SELECT id FROM languages WHERE slug=$1", language.slug);
    languageIds.set(language.slug, Number(row?.id));
  }
  for (const [name, value] of Object.entries(target.options)) await setOption(name, value);

  const workflowIds = new Map<string, number>();
  for (const workflow of target.workflows) {
    await db.execute(`INSERT INTO model_workflows (machine_name,label,initial_state,created_at) VALUES ($1,$2,$3,$4)
      ON CONFLICT(machine_name) DO UPDATE SET label=EXCLUDED.label,initial_state=EXCLUDED.initial_state`,
    workflow.machine_name, workflow.label, workflow.initial_state, workflow.created_at || timestamp);
    const row = await db.one("SELECT id FROM model_workflows WHERE machine_name=$1", workflow.machine_name);
    const id = Number(row?.id);
    workflowIds.set(workflow.machine_name, id);
    for (const state of workflow.states) {
      await db.execute(`INSERT INTO model_workflow_states (workflow_id,state,label,weight,published,created_at) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT(workflow_id,state) DO UPDATE SET label=EXCLUDED.label,weight=EXCLUDED.weight,published=EXCLUDED.published`,
      id, state.state, state.label, state.weight, state.published ? 1 : 0, timestamp);
    }
    for (const transition of workflow.transitions) {
      await db.execute(`INSERT INTO model_workflow_transitions (workflow_id,from_state,to_state,label,weight,min_role,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(workflow_id,from_state,to_state) DO UPDATE SET label=EXCLUDED.label,weight=EXCLUDED.weight,min_role=EXCLUDED.min_role`,
      id, transition.from_state, transition.to_state, transition.label, transition.weight, transition.min_role, timestamp);
    }
  }

  const contentTypeIds = new Map<string, number>();
  for (const type of target.content_types) {
    await db.execute(`INSERT INTO model_content_types (machine_name,label,description,base_type,entity_type,workflow_id,access,position,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(machine_name) DO UPDATE SET label=EXCLUDED.label,description=EXCLUDED.description,base_type=EXCLUDED.base_type,
      entity_type=EXCLUDED.entity_type,workflow_id=EXCLUDED.workflow_id,access=EXCLUDED.access,position=EXCLUDED.position`,
    type.machine_name, type.label, type.description, type.base_type, type.entity_type,
    type.workflow ? workflowIds.get(type.workflow) : null, JSON.stringify(type.access), type.position, type.created_at || timestamp);
    const row = await db.one("SELECT id FROM model_content_types WHERE machine_name=$1", type.machine_name);
    contentTypeIds.set(type.machine_name, Number(row?.id));
  }
  for (const field of target.fields) {
    await db.execute(`INSERT INTO model_fields (content_type_id,machine_name,label,description,field_type,cardinality,required,settings,position,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(content_type_id,machine_name) DO UPDATE SET label=EXCLUDED.label,description=EXCLUDED.description,field_type=EXCLUDED.field_type,
      cardinality=EXCLUDED.cardinality,required=EXCLUDED.required,settings=EXCLUDED.settings,position=EXCLUDED.position`,
    contentTypeIds.get(field.content_type), field.machine_name, field.label, field.description, field.field_type,
    field.cardinality, field.required ? 1 : 0, JSON.stringify(field.settings), field.position, field.created_at || timestamp);
  }
  for (const view of target.views) {
    await db.execute(`INSERT INTO model_views (machine_name,label,base,display,query,fields,filters,sorts,pager,access,published,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT(machine_name) DO UPDATE SET label=EXCLUDED.label,base=EXCLUDED.base,display=EXCLUDED.display,query=EXCLUDED.query,
      fields=EXCLUDED.fields,filters=EXCLUDED.filters,sorts=EXCLUDED.sorts,pager=EXCLUDED.pager,access=EXCLUDED.access,published=EXCLUDED.published,updated_at=EXCLUDED.updated_at`,
    view.machine_name, view.label, view.base, view.display, JSON.stringify(view.query), JSON.stringify(view.fields),
    JSON.stringify(view.filters), JSON.stringify(view.sorts), JSON.stringify(view.pager), view.access, view.published ? 1 : 0,
    view.created_at || timestamp, view.updated_at || timestamp);
  }
  for (const layout of target.layouts) {
    await db.execute(`INSERT INTO model_layouts (machine_name,label,description,regions,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT(machine_name) DO UPDATE SET label=EXCLUDED.label,description=EXCLUDED.description,regions=EXCLUDED.regions,updated_at=EXCLUDED.updated_at`,
    layout.machine_name, layout.label, layout.description, JSON.stringify(layout.regions), timestamp, timestamp);
  }
  for (const bundle of target.bundles) {
    await db.execute(`INSERT INTO model_entity_bundles (entity_table,entity_id,entity_type,content_type_id,created_at) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(entity_table,entity_id) DO UPDATE SET entity_type=EXCLUDED.entity_type,content_type_id=EXCLUDED.content_type_id`,
    bundle.entity_table, bundle.entity_id, bundle.entity_type, contentTypeIds.get(bundle.content_type), bundle.created_at || timestamp);
  }
  for (const row of target.language_strings) {
    await db.execute(`INSERT INTO language_strings (language_id,context,source,translation) VALUES ($1,$2,$3,$4)
      ON CONFLICT(language_id,context,source) DO UPDATE SET translation=EXCLUDED.translation`,
    languageIds.get(row.language_slug), row.context, row.source, row.translation);
  }
  for (const row of target.language_fallbacks) {
    await db.execute(`INSERT INTO language_fallbacks (language_id,fallback_slug,position) VALUES ($1,$2,$3)
      ON CONFLICT(language_id,fallback_slug) DO UPDATE SET position=EXCLUDED.position`,
    languageIds.get(row.language_slug), row.fallback_slug, row.position);
  }
  for (const row of target.slug_translations) {
    await db.execute(`INSERT INTO slug_translations (language_id,kind,source,translation) VALUES ($1,$2,$3,$4)
      ON CONFLICT(language_id,kind,source) DO UPDATE SET translation=EXCLUDED.translation`,
    languageIds.get(row.language_slug), row.kind, row.source, row.translation);
  }

  if (mode === "sync") {
    const targetBundles = new Set(target.bundles.map((item) => `${item.entity_table}\u0000${item.entity_id}`));
    for (const bundle of current.bundles) {
      if (!targetBundles.has(`${bundle.entity_table}\u0000${bundle.entity_id}`)) await db.execute("DELETE FROM model_entity_bundles WHERE entity_table=$1 AND entity_id=$2", bundle.entity_table, bundle.entity_id);
    }
    const targetViews = new Set(target.views.map((item) => item.machine_name));
    for (const view of current.views) if (!targetViews.has(view.machine_name)) await db.execute("DELETE FROM model_views WHERE machine_name=$1", view.machine_name);
    const targetLayoutNames = new Set(target.layouts.map((item) => item.machine_name));
    for (const layout of current.layouts) if (!targetLayoutNames.has(layout.machine_name)) await db.execute("DELETE FROM model_layouts WHERE machine_name=$1", layout.machine_name);
    const targetWorkflows = new Map(target.workflows.map((item) => [item.machine_name, item]));
    for (const workflow of current.workflows) {
      const next = targetWorkflows.get(workflow.machine_name);
      const id = workflowIds.get(workflow.machine_name);
      if (!next || id === undefined) continue;
      const transitions = new Set(next.transitions.map((item) => `${item.from_state}\u0000${item.to_state}`));
      for (const transition of workflow.transitions) {
        if (!transitions.has(`${transition.from_state}\u0000${transition.to_state}`)) await db.execute("DELETE FROM model_workflow_transitions WHERE workflow_id=$1 AND from_state=$2 AND to_state=$3", id, transition.from_state, transition.to_state);
      }
      const states = new Set(next.states.map((item) => item.state));
      for (const state of workflow.states) if (!states.has(state.state)) await db.execute("DELETE FROM model_workflow_states WHERE workflow_id=$1 AND state=$2", id, state.state);
    }
    const targetFields = new Set(target.fields.map((item) => `${item.content_type}\u0000${item.machine_name}`));
    for (const field of current.fields) {
      if (targetFields.has(`${field.content_type}\u0000${field.machine_name}`)) continue;
      await db.execute("DELETE FROM model_fields WHERE content_type_id=(SELECT id FROM model_content_types WHERE machine_name=$1) AND machine_name=$2", field.content_type, field.machine_name);
    }
    const targetTypes = new Set(target.content_types.map((item) => item.machine_name));
    for (const type of current.content_types) {
      if (!targetTypes.has(type.machine_name)) await db.execute("DELETE FROM model_content_types WHERE machine_name=$1", type.machine_name);
    }
    const targetWorkflowNames = new Set(target.workflows.map((item) => item.machine_name));
    for (const workflow of current.workflows) {
      if (targetWorkflowNames.has(workflow.machine_name)) continue;
      const id = await db.one("SELECT id FROM model_workflows WHERE machine_name=$1", workflow.machine_name);
      if (!id) continue;
      await db.execute("DELETE FROM model_workflow_transitions WHERE workflow_id=$1", Number(id.id));
      await db.execute("DELETE FROM model_workflow_states WHERE workflow_id=$1", Number(id.id));
      await db.execute("DELETE FROM model_workflows WHERE machine_name=$1", workflow.machine_name);
    }
    // Language strings, fallbacks and translated slugs are additive in sync:
    // omitting a translation must never make existing multilingual content vanish.
    for (const [name] of Object.entries(current.options)) {
      if (name in target.options || isProtectedSystemOption(name)) continue;
      await deleteOption(name);
    }
  }
}

async function invalidateImportedConfiguration(current: ConfigManifest, target: ConfigManifest): Promise<void> {
  const locales = [...new Set([...current.languages, ...target.languages].map((item) => item.slug))];
  await invalidateConfigCache(locales, ["/", "/studio", "/studio/config"]);
  const entityTypes = new Set([...current.content_types, ...target.content_types].map((item) => resolveBundleEntityType(item).id).filter((item) => item !== "custom"));
  for (const entityType of entityTypes) {
    for (const locale of locales) await invalidateEntityTypeCache(locale, entityType);
  }
}

export async function importManifest(input: unknown, options: ImportOptions = {}): Promise<ImportResult> {
  const mode = options.mode || "merge";
  if (mode !== "merge" && mode !== "sync") throw new ConfigValidationError("Import mode must be merge or sync.");
  const normalized = materializeLabelTranslations(normalizeManifest(input));
  assertNoRawSecrets(normalized);
  const outcome = await withTransaction(async () => {
    const current = await loadActiveConfig();
    validateManifestDependencies(current, normalized, mode);
    await validateDatabaseDependencies(normalized, current, mode);
    const restored = restoreRedactedSecrets(current, normalized);
    const target = materializeLabelTranslations(restored.value);
    const plan = buildImportPlan(materializeLabelTranslations(current), target, mode, restored.preserved);
    if (options.dryRun) return { plan, applied: false, current, target };
    await upsertManifest(target, current, mode);
    return { plan, applied: true, current, target };
  });
  const appliedDiff = outcome.plan.diff.filter((entry) => entry.kind !== "deleted" || (outcome.plan.mode === "sync" && !/^(language_strings|language_fallbacks|slug_translations)\./.test(entry.path)));
  const result: ImportResult = { ...outcome.plan, dryRun: !outcome.applied, applied: changelist(appliedDiff) };
  if (!outcome.applied) return result;
  invalidateLanguageCache();
  try { await invalidateImportedConfiguration(outcome.current, outcome.target); }
  catch { result.warnings.push("Configuration was applied, but cache invalidation failed; retry cache invalidation from the application."); }
  return result;
}

export async function importSnapshot(id: number, options: ImportOptions = {}): Promise<ImportResult> {
  const snapshot = await getSnapshot(id);
  if (!snapshot) throw new ConfigValidationError("Snapshot not found.");
  return { ...await importManifest(snapshot.data, options), snapshot: id };
}

/** Never surface database/JSON parser details that might contain imported values. */
export function configErrorMessage(error: unknown): string {
  return error instanceof ConfigValidationError ? error.message : "The configuration operation failed.";
}

export { parseJson };
