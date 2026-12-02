import { fail } from "@/lib/api";
import { getDb, now, withTransaction } from "@/lib/db";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { groupCan } from "@/lib/assembly/permissions";
import { getAssemblySettings, ensureAssemblyDefaults } from "@/lib/assembly/settings";
import { listForums } from "@/lib/assembly/forums";
import { listAccesses, listGroups } from "@/lib/assembly/members";
import {
  listAssemblyPhrases,
  parseAssemblyPhraseLocale,
  validateAssemblyPhraseKey,
  validateAssemblyPhraseValue,
  type AssemblyPhraseLocale,
} from "@/lib/assembly/phrases";
import {
  ACCESS_PRESETS,
  ASSEMBLY_ACCESS_LEVELS,
  ASSEMBLY_FORUM_CANS,
  ASSEMBLY_GROUP_CANS,
  ASSEMBLY_SETTINGS_DEFAULTS,
  type AssemblySettings,
} from "@/lib/assembly/types";
import { json } from "@/lib/assembly/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TRANSFER_BYTES = 2 * 1024 * 1024;
const SETTINGS_KEY = "__settings__";
const MAX_FORUMS = 1000;
const MAX_GROUPS = 100;
const MAX_ACCESSES = 50;
const MAX_PHRASES = 5000;
const BUILT_IN_GROUPS: Record<number, string> = {
  1: "administrators",
  2: "moderators",
  3: "members",
  4: "guests",
  5: "customers",
};

type Dict = Record<string, unknown>;
type TransferMode = "upsert" | "replace";

interface TransferSettings extends AssemblySettings {}
interface TransferForum {
  id: number;
  title: string;
  slug: string;
  description: string;
  parent_id: number;
  icon: string;
  cover_height: number;
  permissions: Record<string, string>;
  meta_title: string;
  meta_description: string;
  status: "active" | "inactive";
  is_category: boolean;
  layout: number;
  sort_order: number;
  color: string;
  type: string;
}
interface TransferGroup {
  id: number;
  name: string;
  cans: Record<string, boolean>;
  description: string;
  user_title: string;
  role: string;
  access: string;
  color: string;
  visible: boolean;
  secondary: boolean;
  is_default: boolean;
}
interface TransferAccess {
  id: number;
  access: string;
  title: string;
  cans: Record<string, boolean>;
}
interface TransferPhrase {
  id: number;
  locale: AssemblyPhraseLocale;
  key: string;
  value: string;
}
interface TransferBundle {
  format: "assembly-transfer";
  version: 1;
  exported_at: string;
  settings: TransferSettings;
  forums: TransferForum[];
  groups: TransferGroup[];
  accesses: TransferAccess[];
  phrases: TransferPhrase[];
}
interface SectionCount {
  received: number;
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
}
interface TransferCounts {
  settings: SectionCount;
  forums: SectionCount;
  groups: SectionCount;
  accesses: SectionCount;
  phrases: SectionCount;
  total: SectionCount;
}
interface TransferPlan {
  bundle: TransferBundle;
  current: TransferBundle;
  mode: TransferMode;
  counts: TransferCounts;
  blockers: string[];
  warnings: string[];
}

class TransferValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransferValidationError";
  }
}

class TransferBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransferBlockedError";
  }
}

function invalid(message: string): never {
  throw new TransferValidationError(message);
}

function object(value: unknown, label: string): Dict {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} must be an object.`);
  return value as Dict;
}

function exactKeys(value: Dict, allowed: string[], required: string[], label: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`${label} contains unsupported field “${key}”.`);
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) invalid(`${label} is missing “${key}”.`);
  }
}

function text(value: unknown, label: string, min: number, max: number, trim = true): string {
  if (typeof value !== "string") invalid(`${label} must be a string.`);
  if (value.length > max || (!trim && value.length < min)) invalid(`${label} must be ${min}–${max} characters.`);
  const result = trim ? value.trim() : value;
  if (result.length < min || result.length > max) invalid(`${label} must be ${min}–${max} characters.`);
  if (result.includes("\0")) invalid(`${label} contains invalid characters.`);
  return result;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") invalid(`${label} must be true or false.`);
  return value;
}

function array(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value)) invalid(`${label} must be an array.`);
  if (value.length > max) invalid(`${label} may contain at most ${max} items.`);
  return value;
}

function unique<T>(items: T[], key: (item: T) => string, label: string) {
  const seen = new Set<string>();
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) invalid(`${label} contains duplicate “${value}”.`);
    seen.add(value);
  }
}

const NUMBER_LIMITS: Partial<Record<keyof AssemblySettings, [number, number]>> = {
  topicsPerPage: [1, 100],
  postsPerPage: [1, 100],
  questionPostsPerPage: [1, 100],
  threadedPostsPerPage: [1, 100],
  threadedNesting: [1, 10],
  searchMaxResults: [1, 1000],
  editWindowMinutes: [0, 525600],
  deleteWindowMinutes: [0, 525600],
  minTitleLength: [1, 255],
  minBodyLength: [0, 10000],
  defaultLayout: [1, 5],
};

function normalizeSettings(value: unknown): AssemblySettings {
  const input = object(value, "settings");
  const defaults = ASSEMBLY_SETTINGS_DEFAULTS as unknown as Dict;
  const keys = Object.keys(defaults);
  exactKeys(input, keys, keys, "settings");
  const result: Dict = {};
  for (const key of keys) {
    const fallback = defaults[key];
    if (typeof fallback === "boolean") {
      result[key] = boolean(input[key], `settings.${key}`);
    } else if (typeof fallback === "number") {
      result[key] = integer(input[key], `settings.${key}`, ...(NUMBER_LIMITS[key as keyof AssemblySettings] || [0, 1000000]));
    } else if (typeof fallback === "string") {
      result[key] = text(input[key], `settings.${key}`, 0, 200);
    } else {
      invalid(`settings.${key} has an unsupported value type.`);
    }
  }
  return result as unknown as AssemblySettings;
}

function normalizeCans(value: unknown, allowed: readonly string[], label: string): Record<string, boolean> {
  const input = object(value, label);
  const result: Record<string, boolean> = {};
  for (const [key, can] of Object.entries(input)) {
    if (!allowed.includes(key)) invalid(`${label} contains unsupported permission “${key}”.`);
    result[key] = boolean(can, `${label}.${key}`);
  }
  return result;
}

function normalizeForum(value: unknown, index: number): TransferForum {
  const label = `forums[${index}]`;
  const input = object(value, label);
  const keys = ["id", "title", "slug", "description", "parent_id", "icon", "cover_height", "permissions", "meta_title", "meta_description", "status", "is_category", "layout", "sort_order", "color", "type"];
  exactKeys(input, keys, keys, label);
  const status = text(input.status, `${label}.status`, 1, 30);
  if (status !== "active" && status !== "inactive") invalid(`${label}.status must be active or inactive.`);
  const slug = text(input.slug, `${label}.slug`, 1, 200);
  if (!/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(slug)) invalid(`${label}.slug must contain letters, numbers, and single hyphens only.`);
  const permissionsInput = object(input.permissions, `${label}.permissions`);
  const permissions: Record<string, string> = {};
  for (const [key, access] of Object.entries(permissionsInput)) {
    if (key !== "guest" && key !== "guests" && !/^[1-9]\d*$/.test(key)) invalid(`${label}.permissions contains an invalid group key.`);
    if (typeof access !== "string" || !ASSEMBLY_ACCESS_LEVELS.includes(access as any)) invalid(`${label}.permissions.${key} is invalid.`);
    permissions[key] = access;
  }
  return {
    id: integer(input.id, `${label}.id`, 1, 2147483647),
    title: text(input.title, `${label}.title`, 1, 255),
    slug,
    description: text(input.description, `${label}.description`, 0, 5000, false),
    parent_id: integer(input.parent_id, `${label}.parent_id`, 0, 2147483647),
    icon: text(input.icon, `${label}.icon`, 0, 100, false),
    cover_height: integer(input.cover_height, `${label}.cover_height`, 50, 1000),
    permissions,
    meta_title: text(input.meta_title, `${label}.meta_title`, 0, 255, false),
    meta_description: text(input.meta_description, `${label}.meta_description`, 0, 500, false),
    status,
    is_category: boolean(input.is_category, `${label}.is_category`),
    layout: integer(input.layout, `${label}.layout`, 1, 5),
    sort_order: integer(input.sort_order, `${label}.sort_order`, -1000000, 1000000),
    color: text(input.color, `${label}.color`, 0, 50, false),
    type: text(input.type, `${label}.type`, 1, 50),
  };
}

function normalizeGroup(value: unknown, index: number): TransferGroup {
  const label = `groups[${index}]`;
  const input = object(value, label);
  const keys = ["id", "name", "cans", "description", "user_title", "role", "access", "color", "visible", "secondary", "is_default"];
  exactKeys(input, keys, keys, label);
  const access = text(input.access, `${label}.access`, 1, 30);
  if (!Object.prototype.hasOwnProperty.call(ACCESS_PRESETS, access)) invalid(`${label}.access is invalid.`);
  return {
    id: integer(input.id, `${label}.id`, 1, 2147483647),
    name: text(input.name, `${label}.name`, 1, 100),
    cans: normalizeCans(input.cans, ASSEMBLY_GROUP_CANS, `${label}.cans`),
    description: text(input.description, `${label}.description`, 0, 2000, false),
    user_title: text(input.user_title, `${label}.user_title`, 0, 200, false),
    role: text(input.role, `${label}.role`, 0, 100, false),
    access,
    color: text(input.color, `${label}.color`, 0, 50, false),
    visible: boolean(input.visible, `${label}.visible`),
    secondary: boolean(input.secondary, `${label}.secondary`),
    is_default: boolean(input.is_default, `${label}.is_default`),
  };
}

function normalizeAccess(value: unknown, index: number): TransferAccess {
  const label = `accesses[${index}]`;
  const input = object(value, label);
  const keys = ["id", "access", "title", "cans"];
  exactKeys(input, keys, keys, label);
  return {
    id: integer(input.id, `${label}.id`, 1, 2147483647),
    access: text(input.access, `${label}.access`, 1, 100),
    title: text(input.title, `${label}.title`, 1, 200),
    cans: normalizeCans(input.cans, ASSEMBLY_FORUM_CANS, `${label}.cans`),
  };
}

function normalizePhrase(value: unknown, index: number): TransferPhrase {
  const label = `phrases[${index}]`;
  const input = object(value, label);
  const keys = ["id", "locale", "key", "value"];
  exactKeys(input, keys, keys, label);
  let locale: AssemblyPhraseLocale;
  let key: string;
  let phraseValue: string;
  try {
    locale = parseAssemblyPhraseLocale(input.locale);
    key = validateAssemblyPhraseKey(input.key);
    phraseValue = validateAssemblyPhraseValue(input.value);
  } catch (error) {
    invalid(`${label}: ${error instanceof Error ? error.message : "invalid phrase"}`);
  }
  return {
    id: integer(input.id, `${label}.id`, 1, 2147483647),
    locale,
    key,
    value: phraseValue,
  };
}

function normalizeBundle(value: unknown): TransferBundle {
  const input = object(value, "bundle");
  const keys = ["format", "version", "exported_at", "settings", "forums", "groups", "accesses", "phrases"];
  exactKeys(input, keys, keys, "bundle");
  if (input.format !== "assembly-transfer") invalid("bundle.format must be assembly-transfer.");
  if (input.version !== 1) invalid("bundle.version must be 1.");
  const exportedAt = text(input.exported_at, "bundle.exported_at", 20, 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(exportedAt) || Number.isNaN(Date.parse(exportedAt))) {
    invalid("bundle.exported_at must be an ISO UTC timestamp.");
  }
  const forums = array(input.forums, "bundle.forums", MAX_FORUMS).map(normalizeForum);
  const groups = array(input.groups, "bundle.groups", MAX_GROUPS).map(normalizeGroup);
  const accesses = array(input.accesses, "bundle.accesses", MAX_ACCESSES).map(normalizeAccess);
  const phrases = array(input.phrases, "bundle.phrases", MAX_PHRASES).map(normalizePhrase);
  unique(forums, (item) => String(item.id), "bundle.forums");
  unique(forums, (item) => item.slug, "bundle.forums");
  unique(groups, (item) => String(item.id), "bundle.groups");
  unique(groups, (item) => item.name, "bundle.groups");
  unique(accesses, (item) => String(item.id), "bundle.accesses");
  unique(accesses, (item) => item.access, "bundle.accesses");
  unique(phrases, (item) => String(item.id), "bundle.phrases");
  unique(phrases, (item) => `${item.locale}:${item.key}`, "bundle.phrases");

  const forumIds = new Set(forums.map((item) => item.id));
  const groupIds = new Set(groups.map((item) => item.id));
  const forumById = new Map(forums.map((item) => [item.id, item]));
  for (const forum of forums) {
    if (forum.parent_id && !forumIds.has(forum.parent_id)) invalid(`Forum “${forum.title}” has a missing parent forum.`);
    if (forum.parent_id === forum.id) invalid(`Forum “${forum.title}” cannot be its own parent.`);
    for (const key of Object.keys(forum.permissions)) {
      if (key !== "guest" && key !== "guests" && !groupIds.has(Number(key))) invalid(`Forum “${forum.title}” references missing group ${key}.`);
    }
  }
  const visiting = new Set<number>();
  const visited = new Set<number>();
  const visit = (id: number) => {
    if (visiting.has(id)) invalid("Forum parent relationships must not contain cycles.");
    if (visited.has(id)) return;
    visiting.add(id);
    const parent = forumById.get(id)?.parent_id || 0;
    if (parent) visit(parent);
    visiting.delete(id);
    visited.add(id);
  };
  for (const forum of forums) visit(forum.id);

  return {
    format: "assembly-transfer",
    version: 1,
    exported_at: exportedAt,
    settings: normalizeSettings(input.settings),
    forums,
    groups,
    accesses,
    phrases,
  };
}

async function readTransferBundle(): Promise<TransferBundle> {
  await ensureAssemblyDefaults();
  const [settings, forums, groups, accesses, enPhrases, faPhrases] = await Promise.all([
    getAssemblySettings(),
    listForums({ includeInactive: true }),
    listGroups(),
    listAccesses(),
    listAssemblyPhrases("en"),
    listAssemblyPhrases("fa"),
  ]);
  const groupIds = new Set(groups.map((group) => Number(group.id)));
  const safeForums = forums.map((forum) => {
    const permissions: Record<string, string> = {};
    for (const [key, value] of Object.entries(json(forum.permissions, {}) as Dict)) {
      if ((key === "guest" || key === "guests" || groupIds.has(Number(key))) && typeof value === "string" && ASSEMBLY_ACCESS_LEVELS.includes(value as any)) {
        permissions[key] = value;
      }
    }
    return {
      id: Number(forum.id),
      title: forum.title,
      slug: forum.slug,
      description: forum.description || "",
      parent_id: Number(forum.parent_id || 0),
      icon: forum.icon || "",
      cover_height: Number(forum.cover_height || 150),
      permissions,
      meta_title: forum.meta_title || "",
      meta_description: forum.meta_description || "",
      status: forum.status,
      is_category: !!forum.is_category,
      layout: Number(forum.layout || 1),
      sort_order: Number(forum.sort_order || 0),
      color: forum.color || "",
      type: forum.type || "forum",
    };
  });
  const defaults = ASSEMBLY_SETTINGS_DEFAULTS as unknown as Dict;
  const exportedSettings: Dict = {};
  for (const key of Object.keys(defaults)) exportedSettings[key] = (settings as unknown as Dict)[key];
  return normalizeBundle({
    format: "assembly-transfer",
    version: 1,
    exported_at: now(),
    settings: exportedSettings,
    forums: safeForums,
    groups: groups.map((group) => ({
      id: Number(group.id),
      name: group.name,
      cans: json(group.cans, {}),
      description: group.description || "",
      user_title: group.user_title || "",
      role: group.role || "",
      access: group.access,
      color: group.color || "",
      visible: !!group.visible,
      secondary: !!group.secondary,
      is_default: !!group.is_default,
    })),
    accesses: accesses.map((access) => ({
      id: Number(access.id),
      access: access.access,
      title: access.title,
      cans: json(access.cans, {}),
    })),
    phrases: [...enPhrases, ...faPhrases].map((phrase) => ({
      id: phrase.id,
      locale: phrase.locale,
      key: phrase.key,
      value: phrase.value,
    })),
  });
}

function emptyCount(received = 0): SectionCount {
  return { received, created: 0, updated: 0, unchanged: 0, deleted: 0 };
}

function addCounts(target: SectionCount, source: SectionCount): SectionCount {
  return {
    received: target.received + source.received,
    created: target.created + source.created,
    updated: target.updated + source.updated,
    unchanged: target.unchanged + source.unchanged,
    deleted: target.deleted + source.deleted,
  };
}

function countRows<T>(current: T[], incoming: T[], mode: TransferMode, key: (item: T) => string, comparable: (item: T) => unknown = (item) => item): SectionCount {
  const count = emptyCount(incoming.length);
  if (mode === "replace") {
    count.created = incoming.length;
    count.deleted = current.length;
    return count;
  }
  const existing = new Map(current.map((item) => [key(item), item]));
  for (const item of incoming) {
    const prior = existing.get(key(item));
    if (!prior) count.created += 1;
    else if (JSON.stringify(comparable(prior)) === JSON.stringify(comparable(item))) count.unchanged += 1;
    else count.updated += 1;
  }
  return count;
}

function identityConflicts<T extends { id: number }>(current: T[], incoming: T[], naturalKey: (item: T) => string, label: string): string[] {
  const owners = new Map(current.map((item) => [naturalKey(item), item.id]));
  const conflicts: string[] = [];
  for (const item of incoming) {
    const owner = owners.get(naturalKey(item));
    if (owner !== undefined && owner !== item.id) conflicts.push(`${label} “${naturalKey(item)}” already uses id ${owner}, not imported id ${item.id}.`);
  }
  return conflicts;
}

async function createPlan(bundle: TransferBundle, mode: TransferMode): Promise<TransferPlan> {
  const current = await readTransferBundle();
  const settingsCount = JSON.stringify(current.settings) === JSON.stringify(bundle.settings)
    ? { ...emptyCount(1), unchanged: 1 }
    : { ...emptyCount(1), updated: 1 };
  const counts: TransferCounts = {
    settings: settingsCount,
    forums: countRows(current.forums, bundle.forums, mode, (item) => String(item.id)),
    groups: countRows(current.groups, bundle.groups, mode, (item) => String(item.id)),
    accesses: countRows(current.accesses, bundle.accesses, mode, (item) => String(item.id)),
    phrases: countRows(
      current.phrases,
      bundle.phrases,
      mode,
      (item) => `${item.locale}:${item.key}`,
      (item) => ({ locale: item.locale, key: item.key, value: item.value }),
    ),
    total: emptyCount(),
  };
  counts.total = addCounts(counts.total, counts.settings);
  for (const section of [counts.forums, counts.groups, counts.accesses, counts.phrases]) counts.total = addCounts(counts.total, section);

  const blockers: string[] = [];
  const warnings: string[] = [];
  if (mode === "replace") {
    for (const [id, name] of Object.entries(BUILT_IN_GROUPS)) {
      const group = bundle.groups.find((item) => item.id === Number(id));
      if (!group || group.name !== name) blockers.push(`Clear/replace requires the built-in ${name} group with id ${id}.`);
    }
    for (const access of Object.keys(ACCESS_PRESETS)) {
      if (!bundle.accesses.some((item) => item.access === access)) blockers.push(`Clear/replace requires the ${access} access level.`);
    }
    const forumIds = current.forums.map((forum) => forum.id);
    if (forumIds.length) {
      const content = await getDb().one(
        `SELECT ((SELECT COUNT(*) FROM ry_assembly_topics WHERE forum_id=ANY($1::int[])) +
                (SELECT COUNT(*) FROM ry_assembly_posts WHERE forum_id=ANY($1::int[])))::int AS count`,
        forumIds,
      );
      if (Number(content?.count || 0) > 0) blockers.push("Clear/replace is blocked because existing forums contain discussions or replies.");
    }
    const importedGroupIds = new Set(bundle.groups.map((group) => group.id));
    const profiles = await getDb().many("SELECT group_id,secondary_group_ids FROM ry_assembly_profiles");
    const missingProfileGroups = profiles.some((profile) => {
      const ids = [Number(profile.group_id), ...String(profile.secondary_group_ids || "").split(",").map(Number).filter(Boolean)];
      return ids.some((id) => !importedGroupIds.has(id));
    });
    if (missingProfileGroups) blockers.push("Clear/replace is blocked because member profiles use groups that are absent from the bundle.");
    warnings.push("Clear/replace removes current forums, groups, access levels, and phrases before inserting the bundle. Existing forum subscriptions for removed forums are also deleted.");
  } else {
    blockers.push(...identityConflicts(current.groups, bundle.groups, (item) => item.name, "Group"));
    blockers.push(...identityConflicts(current.forums, bundle.forums, (item) => item.slug, "Forum"));
    blockers.push(...identityConflicts(current.accesses, bundle.accesses, (item) => item.access, "Access level"));
    warnings.push("Upsert matches forums, groups, and access levels by imported id, and phrases by locale and key. Records absent from the bundle are retained.");
  }
  return { bundle, current, mode, counts, blockers: [...new Set(blockers)], warnings };
}

async function syncSequence(table: "ry_assembly_forums" | "ry_assembly_groups" | "ry_assembly_accesses" | "ry_assembly_phrases") {
  await getDb().execute(
    `SELECT setval(pg_get_serial_sequence($1,'id'), COALESCE((SELECT MAX(id) FROM ${table}),1), EXISTS(SELECT 1 FROM ${table}))`,
    table,
  );
}

async function applyTransfer(plan: TransferPlan) {
  const { bundle, current, mode } = plan;
  if (mode === "replace") {
    const forumIds = current.forums.map((forum) => forum.id);
    if (forumIds.length) await getDb().execute("DELETE FROM ry_assembly_subscriptions WHERE item_type='forum' AND item_id=ANY($1::int[])", forumIds);
    await getDb().execute("DELETE FROM ry_assembly_forums");
    await getDb().execute("DELETE FROM ry_assembly_groups");
    await getDb().execute("DELETE FROM ry_assembly_accesses");
    await getDb().execute("DELETE FROM ry_assembly_phrases");
  }

  await getDb().execute(
    `INSERT INTO ry_assembly_settings (key,value) VALUES ($1,$2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
    SETTINGS_KEY,
    JSON.stringify(bundle.settings),
  );

  for (const group of bundle.groups) {
    await getDb().execute(
      `INSERT INTO ry_assembly_groups (id,name,cans,description,user_title,role,access,color,visible,secondary,is_default,created_at)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,cans=EXCLUDED.cans,description=EXCLUDED.description,
         user_title=EXCLUDED.user_title,role=EXCLUDED.role,access=EXCLUDED.access,color=EXCLUDED.color,
         visible=EXCLUDED.visible,secondary=EXCLUDED.secondary,is_default=EXCLUDED.is_default`,
      group.id, group.name, JSON.stringify(group.cans), group.description, group.user_title, group.role,
      group.access, group.color, group.visible ? 1 : 0, group.secondary ? 1 : 0, group.is_default ? 1 : 0, now(),
    );
  }
  for (const access of bundle.accesses) {
    await getDb().execute(
      `INSERT INTO ry_assembly_accesses (id,access,title,cans,created_at) VALUES ($1,$2,$3,$4::jsonb,$5)
       ON CONFLICT (id) DO UPDATE SET access=EXCLUDED.access,title=EXCLUDED.title,cans=EXCLUDED.cans`,
      access.id, access.access, access.title, JSON.stringify(access.cans), now(),
    );
  }
  for (const phrase of bundle.phrases) {
    if (mode === "replace") {
      await getDb().execute(
        "INSERT INTO ry_assembly_phrases (id,language,phrase_key,phrase_value) VALUES ($1,$2,$3,$4)",
        phrase.id, phrase.locale, phrase.key, phrase.value,
      );
    } else {
      await getDb().execute(
        `INSERT INTO ry_assembly_phrases (language,phrase_key,phrase_value) VALUES ($1,$2,$3)
         ON CONFLICT (language,phrase_key) DO UPDATE SET phrase_value=EXCLUDED.phrase_value`,
        phrase.locale, phrase.key, phrase.value,
      );
    }
  }
  for (const forum of bundle.forums) {
    await getDb().execute(
      `INSERT INTO ry_assembly_forums
        (id,title,slug,description,parent_id,icon,cover_height,permissions,meta_title,meta_description,status,is_category,layout,sort_order,color,type,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title,slug=EXCLUDED.slug,description=EXCLUDED.description,
         parent_id=EXCLUDED.parent_id,icon=EXCLUDED.icon,cover_height=EXCLUDED.cover_height,permissions=EXCLUDED.permissions,
         meta_title=EXCLUDED.meta_title,meta_description=EXCLUDED.meta_description,status=EXCLUDED.status,
         is_category=EXCLUDED.is_category,layout=EXCLUDED.layout,sort_order=EXCLUDED.sort_order,color=EXCLUDED.color,
         type=EXCLUDED.type,updated_at=EXCLUDED.updated_at`,
      forum.id, forum.title, forum.slug, forum.description, forum.parent_id, forum.icon, forum.cover_height,
      JSON.stringify(forum.permissions), forum.meta_title, forum.meta_description, forum.status, forum.is_category ? 1 : 0,
      forum.layout, forum.sort_order, forum.color, forum.type, now(), now(),
    );
  }
  await syncSequence("ry_assembly_groups");
  await syncSequence("ry_assembly_accesses");
  await syncSequence("ry_assembly_phrases");
  await syncSequence("ry_assembly_forums");
}

async function requireTransferPermission(): Promise<Response | null> {
  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  const [manageSettings, manageForums] = await Promise.all([
    groupCan(viewer, "manage_settings"),
    groupCan(viewer, "manage_forums"),
  ]);
  if (!manageSettings || !manageForums) return fail("Assembly settings and forum management permissions are required.", 403);
  return null;
}

function publicPlan(plan: TransferPlan, dryRun: boolean) {
  return {
    dryRun,
    applied: !dryRun,
    mode: plan.mode,
    counts: plan.counts,
    blockers: plan.blockers,
    warnings: plan.warnings,
  };
}

export async function GET() {
  const denied = await requireTransferPermission();
  if (denied) return denied;
  const bundle = await readTransferBundle();
  if (Buffer.byteLength(JSON.stringify(bundle), "utf8") > MAX_TRANSFER_BYTES - 1024) {
    return fail("The Assembly configuration is too large for a 2 MB transfer bundle.", 413);
  }
  return Response.json(bundle, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="assembly-transfer-${bundle.exported_at.slice(0, 10)}.json"`,
      "cache-control": "no-store",
    },
  });
}

export async function POST(req: Request) {
  const denied = await requireTransferPermission();
  if (denied) return denied;
  try {
    const declaredLength = Number(req.headers.get("content-length") || 0);
    if (declaredLength > MAX_TRANSFER_BYTES) return fail("Assembly transfer files must be 2 MB or smaller.", 413);
    const raw = await req.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_TRANSFER_BYTES) return fail("Assembly transfer files must be 2 MB or smaller.", 413);
    let body: Dict;
    try {
      body = object(JSON.parse(raw), "request");
    } catch (error) {
      if (error instanceof TransferValidationError) throw error;
      invalid("Transfer payload must be valid JSON.");
    }
    exactKeys(body, ["bundle", "mode", "dryRun"], ["bundle"], "request");
    const mode = body.mode === undefined ? "upsert" : body.mode;
    if (mode !== "upsert" && mode !== "replace") invalid("mode must be upsert or replace.");
    const dryRun = body.dryRun === undefined ? true : body.dryRun;
    if (typeof dryRun !== "boolean") invalid("dryRun must be true or false.");
    const bundle = normalizeBundle(body.bundle);

    if (dryRun) return Response.json(publicPlan(await createPlan(bundle, mode), true), { headers: { "cache-control": "no-store" } });
    const result = await withTransaction(async () => {
      const plan = await createPlan(bundle, mode);
      if (plan.blockers.length) throw new TransferBlockedError(plan.blockers.join(" "));
      await applyTransfer(plan);
      return publicPlan(plan, false);
    });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof TransferValidationError) return fail(error.message, 400);
    if (error instanceof TransferBlockedError) return fail(error.message, 409);
    if ((error as any)?.code === "23505") return fail("The transfer conflicts with an existing Assembly record. Preview the bundle again.", 409);
    throw error;
  }
}
