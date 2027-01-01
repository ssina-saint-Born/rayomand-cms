import { getDb, now, withTransaction } from "../db";
import { cachedRead, layoutCacheContext } from "../cache";
import type { Block } from "../types";
import { parseJson } from "../shop/core";
import { validateMediaReference } from "../media-references";
import { validateStructuredBlockAttrs } from "../structured-blocks";

export interface LayoutRegion {
  id: string;
  machine_name: string;
  label: string;
  blocks: Block[];
}

export interface LayoutDefinition {
  id: number;
  machine_name: string;
  label: string;
  description: string;
  regions: LayoutRegion[];
  created_at: string;
  updated_at: string;
}

export interface LayoutValidationResult {
  ok: boolean;
  errors: string[];
  regions: LayoutRegion[];
}

const KNOWN_BLOCK_TYPES = new Set([
  "paragraph", "heading", "image", "gallery", "list", "quote", "pullquote",
  "code", "verse", "separator", "spacer", "html", "buttons", "cover", "embed",
  "faq", "howto", "related", "siblings", "reading_time", "video", "location",
  "layout", "section",
]);
const MACHINE_NAME = /^[a-z][a-z0-9_]*$/;
const REGION_ID = /^[a-z][a-z0-9_-]*$/;

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validateBlock(block: unknown, path: string, errors: string[], ids: Set<string>): Block | null {
  const errorCount = errors.length;
  if (!isRecord(block)) {
    errors.push(`${path}: block must be an object.`);
    return null;
  }
  if (typeof block.id !== "string" || !block.id.trim() || block.id.length > 128) {
    errors.push(`${path}: block id is required.`);
    return null;
  }
  if (ids.has(block.id)) {
    errors.push(`${path}: block ids must be unique.`);
    return null;
  }
  ids.add(block.id);
  if (typeof block.type !== "string" || !KNOWN_BLOCK_TYPES.has(block.type)) {
    errors.push(`${path}: unsupported block type.`);
    return null;
  }
  if (!isRecord(block.attrs)) {
    errors.push(`${path}: block attrs must be an object.`);
    return null;
  }
  const a = block.attrs;
  for (const error of validateStructuredBlockAttrs(block.type, a)) errors.push(`${path}: ${error}`);
  const stringAttrs = ["text", "html", "url", "alt", "caption", "citation"];
  for (const key of stringAttrs) {
    if (a[key] !== undefined && typeof a[key] !== "string") errors.push(`${path}: ${key} must be text.`);
  }
  if (a.align !== undefined && !["left", "center", "right"].includes(a.align)) errors.push(`${path}: invalid alignment.`);
  if (a.level !== undefined && (!Number.isInteger(a.level) || a.level < 1 || a.level > 6)) errors.push(`${path}: heading level must be between 1 and 6.`);
  if (a.height !== undefined && (!Number.isFinite(a.height) || Number(a.height) < 0 || Number(a.height) > 2000)) errors.push(`${path}: invalid spacer height.`);
  if (block.type === "list" && a.items !== undefined && (!Array.isArray(a.items) || a.items.some((item: unknown) => typeof item !== "string"))) errors.push(`${path}: list items must be text.`);
  if (a.buttons !== undefined && (!Array.isArray(a.buttons) || a.buttons.some((button: unknown) => !isRecord(button) || typeof button.text !== "string" || typeof button.url !== "string"))) errors.push(`${path}: invalid buttons.`);
  if (block.type === "image" || block.type === "cover") {
    const mediaError = validateMediaReference(a);
    if (mediaError) errors.push(`${path}: ${mediaError}`);
  }
  if (block.type === "gallery") {
    if (a.images !== undefined && !Array.isArray(a.images)) errors.push(`${path}: gallery images must be an array.`);
    else (a.images || []).forEach((image: unknown, index: number) => {
      const mediaError = validateMediaReference(image);
      if (mediaError) errors.push(`${path}: image ${index + 1}: ${mediaError}`);
    });
  }
  if (block.type === "layout" || block.type === "section") {
    const hasLayout = typeof a.layout_id === "number" && Number.isInteger(a.layout_id) && a.layout_id > 0;
    const hasMachine = typeof a.machine_name === "string" && MACHINE_NAME.test(a.machine_name);
    if (a.layout_id != null && !hasLayout) errors.push(`${path}: invalid layout id.`);
    if (a.machine_name !== undefined && a.machine_name !== "" && !hasMachine) errors.push(`${path}: invalid layout machine name.`);
    if (!hasLayout && !hasMachine) errors.push(`${path}: a layout reference is required.`);
    if (block.type === "section") {
      const hasSection = typeof a.section_id === "string" && REGION_ID.test(a.section_id);
      const hasSectionMachine = typeof a.section_machine_name === "string" && MACHINE_NAME.test(a.section_machine_name);
      if (a.section_id !== undefined && a.section_id !== "" && !hasSection) errors.push(`${path}: invalid section id.`);
      if (a.section_machine_name !== undefined && a.section_machine_name !== "" && !hasSectionMachine) errors.push(`${path}: invalid section machine name.`);
      if (!hasSection && !hasSectionMachine) errors.push(`${path}: a section reference is required.`);
    }
  }
  return errors.length === errorCount ? { id: block.id, type: block.type, attrs: a } : null;
}

/** Validate the JSON stored in model_layouts.regions without mutating the caller's object. */
export function validateLayoutRegions(raw: unknown): LayoutValidationResult {
  const errors: string[] = [];
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); }
    catch { return { ok: false, errors: ["Regions must be valid JSON."], regions: [] }; }
  }
  if (!Array.isArray(value)) return { ok: false, errors: ["Regions must be an array."], regions: [] };
  if (value.length < 1) errors.push("At least one region is required.");
  if (value.length > 50) errors.push("A layout can contain at most 50 regions.");
  const regionIds = new Set<string>();
  const regionMachines = new Set<string>();
  const blockIds = new Set<string>();
  const regions: LayoutRegion[] = [];
  value.forEach((region, index) => {
    const path = `Region ${index + 1}`;
    if (!isRecord(region)) {
      errors.push(`${path}: region must be an object.`);
      return;
    }
    if (typeof region.id !== "string" || !REGION_ID.test(region.id) || region.id.length > 64) errors.push(`${path}: invalid region id.`);
    else if (regionIds.has(region.id)) errors.push(`${path}: region ids must be unique.`);
    else regionIds.add(region.id);
    if (typeof region.machine_name !== "string" || !MACHINE_NAME.test(region.machine_name) || region.machine_name.length > 64) errors.push(`${path}: invalid region machine name.`);
    else if (regionMachines.has(region.machine_name)) errors.push(`${path}: region machine names must be unique.`);
    else regionMachines.add(region.machine_name);
    if (typeof region.label !== "string" || !region.label.trim() || region.label.length > 160) errors.push(`${path}: a region label is required.`);
    if (!Array.isArray(region.blocks)) {
      errors.push(`${path}: blocks must be an array.`);
      return;
    }
    if (region.blocks.length > 200) errors.push(`${path}: a region can contain at most 200 blocks.`);
    const blocks: Block[] = [];
    region.blocks.forEach((block, blockIndex) => {
      const validated = validateBlock(block, `${path}, block ${blockIndex + 1}`, errors, blockIds);
      if (validated) blocks.push(validated);
    });
    regions.push({ id: String(region.id || ""), machine_name: String(region.machine_name || ""), label: String(region.label || ""), blocks });
  });
  if (errors.length > 0) return { ok: false, errors, regions };
  try {
    if (JSON.stringify(regions).length > 1_000_000) errors.push("Layout is too large.");
  } catch { errors.push("Layout contains invalid values."); }
  return { ok: errors.length === 0, errors, regions };
}

export function validateLayoutInput(input: Record<string, any>): { ok: boolean; errors: string[]; machine_name: string; label: string; description: string; regions: LayoutRegion[] } {
  const errors: string[] = [];
  const source = isRecord(input) ? input : {};
  const machine_name = typeof source.machine_name === "string" ? source.machine_name.trim() : "";
  const label = typeof source.label === "string" ? source.label.trim() : "";
  const description = typeof source.description === "string" ? source.description.trim() : "";
  if (!MACHINE_NAME.test(machine_name) || machine_name.length > 64) errors.push("Use lowercase letters, numbers and underscores for the machine name.");
  if (source.label !== undefined && typeof source.label !== "string") errors.push("The layout label must be text.");
  else if (!label || label.length > 160) errors.push("A layout label is required.");
  if (source.description !== undefined && typeof source.description !== "string") errors.push("The layout description must be text.");
  if (description.length > 2000) errors.push("The layout description is too long.");
  const checked = validateLayoutRegions(source.regions);
  errors.push(...checked.errors);
  return { ok: errors.length === 0, errors, machine_name, label, description, regions: checked.regions };
}

function hydrate(row: any): LayoutDefinition {
  return {
    ...row,
    id: Number(row.id),
    description: String(row.description || ""),
    regions: parseJson(row.regions, []),
  };
}

export async function listLayouts(locale?: string): Promise<LayoutDefinition[]> {
  const read = async () => (await getDb().many("SELECT * FROM model_layouts ORDER BY label, id")).map(hydrate);
  // A locale means a public render: the definitions are the same for every
  // visitor, so the read is stored under the layout tags.
  return locale ? cachedRead(["layouts", locale], layoutCacheContext(locale, "all"), read) : read();
}

export async function getLayout(id: number): Promise<LayoutDefinition | null> {
  const row = await getDb().one("SELECT * FROM model_layouts WHERE id=$1", id);
  return row ? hydrate(row) : null;
}

export async function getLayoutByMachineName(machineName: string): Promise<LayoutDefinition | null> {
  const row = await getDb().one("SELECT * FROM model_layouts WHERE machine_name=$1", machineName);
  return row ? hydrate(row) : null;
}

export async function createLayout(input: Record<string, any>): Promise<LayoutDefinition> {
  const checked = validateLayoutInput(input);
  if (!checked.ok) throw new Error(checked.errors[0] || "Invalid layout.");
  return withTransaction(async () => {
    const db = getDb();
    const t = now();
    try {
      const result = await db.execute(
        "INSERT INTO model_layouts (machine_name,label,description,regions,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        checked.machine_name, checked.label, checked.description, JSON.stringify(checked.regions), t, t,
      );
      return (await getLayout(Number(result.id)))!;
    } catch (error: any) {
      if (error?.code === "23505") throw new Error("A layout with this machine name already exists.");
      throw error;
    }
  });
}

export async function updateLayout(id: number, input: Record<string, any>): Promise<LayoutDefinition> {
  const checked = validateLayoutInput(input);
  if (!checked.ok) throw new Error(checked.errors[0] || "Invalid layout.");
  return withTransaction(async () => {
    const db = getDb();
    if (!(await getLayout(id))) throw new Error("Layout not found.");
    try {
      await db.execute(
        "UPDATE model_layouts SET machine_name=$1,label=$2,description=$3,regions=$4,updated_at=$5 WHERE id=$6",
        checked.machine_name, checked.label, checked.description, JSON.stringify(checked.regions), now(), id,
      );
    } catch (error: any) {
      if (error?.code === "23505") throw new Error("A layout with this machine name already exists.");
      throw error;
    }
    return (await getLayout(id))!;
  });
}

export async function deleteLayout(id: number): Promise<boolean> {
  const result = await getDb().execute("DELETE FROM model_layouts WHERE id=$1", id);
  return Number(result.changes) > 0;
}

export function findReferencedLayout(block: Block, layouts: LayoutDefinition[]): LayoutDefinition | null {
  const id = Number(block.attrs?.layout_id);
  if (Number.isInteger(id) && id > 0) {
    const byId = layouts.find((layout) => layout.id === id);
    if (byId) return byId;
  }
  const machine = String(block.attrs?.machine_name || "");
  return machine ? layouts.find((layout) => layout.machine_name === machine) || null : null;
}
