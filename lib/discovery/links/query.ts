import { discoveryKind } from "../service";
import type { DiscoveryEntityKind } from "../types";
import type { DiscoveryEntityRef } from "../links";

function integer(value: string | null, fallback: number, minimum: number, maximum: number): number {
  if (value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Value must be an integer between ${minimum} and ${maximum}.`);
  }
  return parsed;
}

export function parsePagination(params: URLSearchParams): { page: number; per_page: number } {
  return {
    page: integer(params.get("page"), 1, 1, 1000000),
    per_page: integer(params.get("per_page"), 20, 1, 100),
  };
}

export function parseEntityRef(params: URLSearchParams, required = true): DiscoveryEntityRef | null {
  const kindValue = params.get("kind") ?? params.get("entity_kind");
  const idValue = params.get("id") ?? params.get("entity_id");
  if (!kindValue && !idValue && !required) return null;
  const kind = kindValue ? discoveryKind(kindValue) : null;
  const id = Number(idValue);
  if (!kind || !Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid entity.");
  return { kind, id };
}

export function parseBodyEntityRef(body: unknown): DiscoveryEntityRef {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid entity payload.");
  const input = body as Record<string, unknown>;
  const kind = discoveryKind(String(input.kind ?? input.entity_kind ?? ""));
  const id = Number(input.id ?? input.entity_id);
  if (!kind || !Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid entity.");
  return { kind, id };
}

export function parseSuggestionLimit(body: unknown): number {
  const value = body && typeof body === "object" ? (body as Record<string, unknown>).limit : undefined;
  return integer(value === undefined ? null : String(value), 5, 1, 20);
}

export function parseSuggestionStatus(value: string | null): "open" | "dismissed" | "inserted" {
  const status = value || "open";
  if (status !== "open" && status !== "dismissed" && status !== "inserted") throw new Error("Invalid suggestion status.");
  return status;
}

export function parseWorkoutFilters(params: URLSearchParams): { kind?: DiscoveryEntityKind; language?: string } {
  const kindValue = params.get("kind");
  const kind = kindValue ? discoveryKind(kindValue) : null;
  if (kindValue && !kind) throw new Error("Invalid entity kind.");
  const language = params.get("language")?.trim().slice(0, 64) || undefined;
  return { kind: kind ?? undefined, language };
}
