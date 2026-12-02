import { validateDiscoveryJson } from "./service";
import type {
  DiscoveryConnection,
  DiscoveryPerson,
  DiscoveryPlan,
  DiscoveryRepresentation,
  DiscoverySchemaBinding,
  DiscoverySchemaTemplate,
} from "./types";

export function discoveryObject(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid object payload.");
  return value as Record<string, any>;
}

export function discoveryText(value: unknown, label: string, max = 300, allowEmpty = true): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string.`);
  const text = value.trim();
  if (!allowEmpty && !text) throw new Error(`${label} is required.`);
  if (text.length > max) throw new Error(`${label} is too long.`);
  return text;
}

export function discoveryId(value: unknown, label = "id"): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Invalid ${label}.`);
  return id;
}

export function discoveryStringList(value: unknown, label: string, max = 50): string[] {
  if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== "string"))
    throw new Error(`Invalid ${label}.`);
  return value.map((item) => item.trim()).filter(Boolean).map((item) => item.slice(0, 500));
}

export function validateSchemaTemplate(input: unknown): DiscoverySchemaTemplate {
  const body = discoveryObject(input);
  const machineName = discoveryText(body.machine_name, "Machine name", 100, false)
    .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (!machineName) throw new Error("Invalid machine name.");
  const schemaType = discoveryText(body.schema_type, "Schema type", 100, false);
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(schemaType)) throw new Error("Invalid schema type.");
  const template = body.template ?? {};
  if (!validateDiscoveryJson(template) || !template || typeof template !== "object" || Array.isArray(template))
    throw new Error("Invalid schema template.");
  return {
    id: body.id === undefined ? undefined : discoveryId(body.id),
    machine_name: machineName,
    label: discoveryText(body.label, "Label", 200, false),
    schema_type: schemaType,
    template: template as Record<string, unknown>,
    enabled: body.enabled !== false,
  };
}

export function validateSchemaBindings(input: unknown): Array<Omit<DiscoverySchemaBinding, "entity_kind" | "entity_id">> {
  if (!Array.isArray(input) || input.length > 20) throw new Error("Invalid schema bindings.");
  return input.map((value) => {
    const body = discoveryObject(value);
    const schemaType = discoveryText(body.schema_type ?? "", "Schema type", 100);
    if (schemaType && !/^[A-Za-z][A-Za-z0-9]*$/.test(schemaType)) throw new Error("Invalid schema type.");
    const templateId = body.template_id === null || body.template_id === undefined || body.template_id === ""
        ? null : discoveryId(body.template_id, "Template");
    if (!schemaType && !templateId) throw new Error("A schema type or template is required.");
    const properties = body.properties ?? {};
    if (!validateDiscoveryJson(properties) || !properties || typeof properties !== "object" || Array.isArray(properties))
      throw new Error("Invalid schema properties.");
    const priority = Number(body.priority ?? 0);
    if (!Number.isInteger(priority) || priority < -1000 || priority > 1000) throw new Error("Invalid schema priority.");
    return {
      template_id: templateId,
      schema_type: schemaType,
      properties: properties as Record<string, unknown>,
      priority,
      enabled: body.enabled !== false,
    };
  });
}

export function validatePerson(input: unknown, userId: number): DiscoveryPerson {
  const body = discoveryObject(input);
  const sameAs = discoveryStringList(body.same_as ?? [], "Profile URLs");
  if (sameAs.some((url) => !/^https?:\/\//i.test(url))) throw new Error("Profile URLs must use HTTP or HTTPS.");
  if (body.birth_date !== undefined && body.birth_date !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.birth_date)))
    throw new Error("Invalid birth date.");
  return {
    user_id: userId,
    honorific: discoveryText(body.honorific ?? "", "Honorific", 80),
    job_title: discoveryText(body.job_title ?? "", "Job title", 200),
    employer: discoveryText(body.employer ?? "", "Employer", 200),
    same_as: sameAs,
    knows_about: discoveryStringList(body.knows_about ?? [], "Expertise", 100),
    awards: discoveryStringList(body.awards ?? [], "Awards", 100),
    languages: discoveryStringList(body.languages ?? [], "Languages", 50),
    birth_date: discoveryText(body.birth_date ?? "", "Birth date", 10),
    gender: discoveryText(body.gender ?? "", "Gender", 80),
  };
}

export function validateRepresentation(input: unknown): DiscoveryRepresentation {
  const body = discoveryObject(input);
  const kinds = ["site", "post", "page", "product", "term", "location"];
  const representationKinds = ["organization", "local", "video", "news"];
  if (!kinds.includes(String(body.entity_kind))) throw new Error("Invalid representation entity.");
  if (!representationKinds.includes(String(body.kind))) throw new Error("Invalid representation type.");
  const data = body.data ?? {};
  if (!validateDiscoveryJson(data) || !data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Invalid representation data.");
  const entityKind = String(body.entity_kind) as DiscoveryRepresentation["entity_kind"];
  return {
    id: body.id === undefined ? undefined : discoveryId(body.id),
    entity_kind: entityKind,
    entity_id: entityKind === "site" || entityKind === "location" ? 0 : discoveryId(body.entity_id, "Entity"),
    kind: String(body.kind) as DiscoveryRepresentation["kind"],
    data: data as Record<string, any>,
    enabled: body.enabled !== false,
  };
}

export function validatePlan(input: unknown, userId: number, previous?: DiscoveryPlan): DiscoveryPlan {
  const body = discoveryObject(input);
  const rawItems = body.items ?? previous?.items ?? [];
  if (!Array.isArray(rawItems) || rawItems.length > 100) throw new Error("Invalid content plan items.");
  const items = rawItems.map((value) => {
    const item = discoveryObject(value);
    return {
      title: discoveryText(item.title, "Item title", 300, false),
      intent: discoveryText(item.intent ?? "", "Intent", 100),
      primary_keyphrase: discoveryText(item.primary_keyphrase ?? "", "Primary keyphrase", 191),
      supporting_keyphrases: discoveryStringList(item.supporting_keyphrases ?? [], "Supporting keyphrases", 20),
      outline: discoveryStringList(item.outline ?? [], "Outline", 100),
      internal_links: discoveryStringList(item.internal_links ?? [], "Internal links", 100),
    };
  });
  const status = String(body.status ?? previous?.status ?? "draft");
  if (!["draft", "ready", "archived"].includes(status)) throw new Error("Invalid content plan status.");
  const targetDate = body.target_date ?? previous?.target_date ?? null;
  if (targetDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate))) throw new Error("Invalid target date.");
  return {
    id: previous?.id,
    title: discoveryText(body.title ?? previous?.title ?? "", "Plan title", 300, false),
    brief: discoveryText(body.brief ?? previous?.brief ?? "", "Brief", 5000),
    lang: discoveryText(body.lang ?? previous?.lang ?? "", "Language", 20),
    status: status as DiscoveryPlan["status"],
    target_date: targetDate ? String(targetDate) : null,
    items,
    created_by: previous?.created_by ?? userId,
  };
}

export function validateConnection(input: unknown): DiscoveryConnection {
  const body = discoveryObject(input);
  const kinds = ["keywords", "ranking", "search_console", "analytics", "pagespeed", "mastodon", "algolia", "custom"];
  if (!kinds.includes(String(body.kind))) throw new Error("Invalid connection type.");
  const baseUrl = discoveryText(body.base_url ?? "", "Base URL", 2048);
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new Error("Base URL must use HTTP or HTTPS.");
  const headers = body.headers ?? {};
  if (!validateDiscoveryJson(headers) || !headers || typeof headers !== "object" || Array.isArray(headers))
    throw new Error("Invalid connection headers.");
  if (Object.keys(headers).length > 50 || Object.values(headers).some((value) => typeof value !== "string" || value.length > 2000))
    throw new Error("Invalid connection headers.");
  const config = body.config ?? {};
  if (!validateDiscoveryJson(config) || !config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Invalid connection configuration.");
  if (body.api_key !== undefined && (typeof body.api_key !== "string" || body.api_key.length > 8192))
    throw new Error("Invalid API key.");
  return {
    id: body.id === undefined ? undefined : discoveryId(body.id),
    name: discoveryText(body.name, "Connection name", 200, false),
    kind: String(body.kind) as DiscoveryConnection["kind"],
    base_url: baseUrl,
    api_key: body.api_key,
    headers: headers as Record<string, string>,
    config: config as Record<string, any>,
    enabled: body.enabled !== false,
  };
}
