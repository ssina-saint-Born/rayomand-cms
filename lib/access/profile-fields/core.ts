/**
 * Custom profile fields.
 *
 * The owner defines fields in the admin; a separate front-end asks this module
 * what to render instead of hard-coding a form. Answers are stored in the
 * existing `user_meta` table, so adding a field never changes the schema.
 */

import { getDb, now } from "@/lib/db";
import { getUserMeta } from "@/lib/access/users";

export const FIELD_KINDS = ["text", "longtext", "number", "date", "select", "checkbox"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface ProfileField {
  id: number;
  key: string;
  label: string;
  kind: FieldKind;
  help_text: string;
  required: boolean;
  on_register: boolean;
  on_dashboard: boolean;
  choices: string[];
  sort_order: number;
}

export interface ProfileFieldInput {
  label: string;
  kind: FieldKind;
  help_text?: string;
  required?: boolean;
  on_register?: boolean;
  on_dashboard?: boolean;
  choices?: string[];
}

function rowToField(row: any): ProfileField {
  let choices: string[] = [];
  try {
    const parsed = JSON.parse(row.choices || "[]");
    if (Array.isArray(parsed)) choices = parsed.map((c) => String(c));
  } catch { /* an unusable list means no options */ }
  return {
    id: Number(row.id),
    key: String(row.key),
    label: String(row.label || ""),
    kind: (FIELD_KINDS.includes(row.kind) ? row.kind : "text") as FieldKind,
    help_text: String(row.help_text || ""),
    required: Number(row.required) === 1,
    on_register: Number(row.on_register) !== 0,
    on_dashboard: Number(row.on_dashboard) !== 0,
    choices,
    sort_order: Number(row.sort_order) || 0,
  };
}

/** Storage key inside `user_meta`. Namespaced so it can never collide. */
export function metaKeyFor(key: string): string {
  return `profile_${key}`;
}

/** A machine key derived from the label: `City` becomes `city`. */
export function slugForKey(label: string): string {
  return String(label || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "field";
}

export function isValidFieldKey(key: unknown): key is string {
  return typeof key === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(key);
}

/** True for a plain answer bag; arrays and null are not answer bags. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function listProfileFields(): Promise<ProfileField[]> {
  const rows = await getDb().many("SELECT * FROM user_profile_fields ORDER BY sort_order ASC, id ASC");
  return rows.map(rowToField);
}

export async function listRegisterFields(): Promise<ProfileField[]> {
  return (await listProfileFields()).filter((field) => field.on_register);
}

export async function listDashboardFields(): Promise<ProfileField[]> {
  return (await listProfileFields()).filter((field) => field.on_dashboard);
}

export async function createProfileField(input: ProfileFieldInput): Promise<ProfileField> {
  const label = String(input.label || "").trim().slice(0, 120);
  if (!label) throw new Error("A field needs a name.");
  const kind = FIELD_KINDS.includes(input.kind) ? input.kind : "text";
  if (kind === "select" && !(input.choices || []).length)
    throw new Error("A dropdown needs at least one option.");
  const base = slugForKey(label);
  // Keep the key unique; `_2` is appended rather than rejected so an owner can
  // have two "Phone" fields.
  let key = base;
  for (let suffix = 2; suffix < 100; suffix++) {
    const clash = await getDb().one("SELECT id FROM user_profile_fields WHERE key=$1", key);
    if (!clash) break;
    key = `${base}_${suffix}`;
  }
  const choices = kind === "select" ? (input.choices || []).map((c) => String(c).slice(0, 120)).slice(0, 100) : [];
  const row = await getDb().one(
    `INSERT INTO user_profile_fields (key,label,kind,help_text,required,on_register,on_dashboard,choices,sort_order,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    key,
    label,
    kind,
    String(input.help_text || "").slice(0, 300),
    input.required ? 1 : 0,
    input.on_register === false ? 0 : 1,
    input.on_dashboard === false ? 0 : 1,
    JSON.stringify(choices),
    Number((await getDb().one("SELECT COALESCE(MAX(sort_order),0)::int AS m FROM user_profile_fields")).m) + 1,
    now(),
  );
  return rowToField(row);
}

export async function updateProfileField(id: number, input: Partial<ProfileFieldInput>): Promise<ProfileField> {
  const existing = await getDb().one("SELECT * FROM user_profile_fields WHERE id=$1", id);
  if (!existing) throw new Error("That field does not exist.");
  const patch: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    values.push(value);
    patch.push(`${column}=$${values.length}`);
  };
  if (input.label !== undefined) set("label", String(input.label).trim().slice(0, 120));
  if (input.kind !== undefined && FIELD_KINDS.includes(input.kind)) set("kind", input.kind);
  if (input.help_text !== undefined) set("help_text", String(input.help_text).slice(0, 300));
  if (input.required !== undefined) set("required", input.required ? 1 : 0);
  if (input.on_register !== undefined) set("on_register", input.on_register ? 1 : 0);
  if (input.on_dashboard !== undefined) set("on_dashboard", input.on_dashboard ? 1 : 0);
  if (input.choices !== undefined) set("choices", JSON.stringify(input.choices.map((c) => String(c).slice(0, 120)).slice(0, 100)));
  if (!patch.length) return rowToField(existing);
  values.push(id);
  const row = await getDb().one(
    `UPDATE user_profile_fields SET ${patch.join(", ")} WHERE id=$${values.length} RETURNING *`,
    ...values,
  );
  return rowToField(row);
}

export async function deleteProfileField(id: number): Promise<void> {
  await getDb().execute("DELETE FROM user_profile_fields WHERE id=$1", id);
}

export type FieldValues = Record<string, string>;

/**
 * Validates answers against the field definitions and returns the problems.
 * A value that fails its rule names the field so the form can highlight it.
 */
export function validateFieldValues(fields: ProfileField[], values: FieldValues): Record<string, string> {
  const errors: Record<string, string> = {};
  const actualKeys = new Set(Object.keys(values));
  for (const field of fields) {
    const raw = values[field.key];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) {
      if (field.required) errors[field.key] = `${field.label} is required.`;
      continue;
    }
    switch (field.kind) {
      case "number":
        if (!/^-?\d+(\.\d+)?$/.test(value)) errors[field.key] = `${field.label} must be a number.`;
        break;
      case "date":
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) errors[field.key] = `${field.label} must be a date.`;
        break;
      case "select":
        if (field.choices.length && !field.choices.includes(value))
          errors[field.key] = `${field.label} must be one of the offered options.`;
        break;
      case "checkbox":
        if (!["0", "1", "true", "false", "yes", "no"].includes(value.toLowerCase()))
          errors[field.key] = `${field.label} must be yes or no.`;
        break;
      default:
        break;
    }
    if (value.length > 2000) errors[field.key] = `${field.label} is too long.`;
    actualKeys.delete(field.key);
  }
  // An answer for a field that no longer exists is a bug or a tampered form.
  if (actualKeys.size) return { ...errors, _unknown: "Some fields are no longer offered." };
  return errors;
}

/** Normalises an answer for storage (checkbox becomes 0/1, others as typed). */
export function normaliseFieldValue(field: ProfileField, value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value).trim();
  // An unanswered optional field stays empty; a checkbox that was never touched
  // is "no", which is still a real answer worth storing.
  if (!raw && field.kind === "checkbox") return "";
  if (field.kind === "checkbox") {
    return ["1", "true", "yes", "on"].includes(raw.toLowerCase()) ? "1" : "0";
  }
  return raw.slice(0, 2000);
}

export async function saveFieldValues(userId: number, fields: ProfileField[], values: FieldValues): Promise<void> {
  for (const field of fields) {
    const stored = normaliseFieldValue(field, values[field.key]);
    // An unanswered optional field is not written, so an empty answer never
    // becomes a row that has to be read back and explained later. A field the
    // owner made mandatory is rejected by validation before it gets here.
    if (!stored) continue;
    await getDb().execute(
      `INSERT INTO user_meta (user_id,key,value) VALUES ($1,$2,$3)
       ON CONFLICT (user_id,key) DO UPDATE SET value=EXCLUDED.value`,
      userId, metaKeyFor(field.key), stored,
    );
  }
}

export async function readFieldValues(userId: number, fields: ProfileField[]): Promise<FieldValues> {
  const out: FieldValues = {};
  for (const field of fields) {
    const stored = await getUserMeta(userId, metaKeyFor(field.key));
    out[field.key] = stored ?? "";
  }
  return out;
}