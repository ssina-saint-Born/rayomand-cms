import { fail, ok } from "@/lib/api";
import { ConfigValidationError, configErrorMessage } from "@/lib/modeling/config";

const MAX_BODY_BYTES = 5 * 1024 * 1024;

export function adminOk(data: unknown, status = 200): Response {
  const response = ok(data, status);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export function configFail(error: unknown): Response {
  const message = error instanceof Error ? error.message : "";
  const response = fail(configErrorMessage(error), error instanceof ConfigValidationError && message === "Snapshot not found." ? 404 : 400);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export function snapshotId(value: string): number {
  if (!/^[1-9][0-9]*$/.test(value)) throw new ConfigValidationError("Invalid snapshot id.");
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw new ConfigValidationError("Invalid snapshot id.");
  return id;
}

export async function configBody(req: Request): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new ConfigValidationError("Configuration payload is too large.");
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) throw new ConfigValidationError("Configuration payload is too large.");
  if (!raw.trim()) return {};
  let body: unknown;
  try { body = JSON.parse(raw); }
  catch { throw new ConfigValidationError("Configuration payload must be valid JSON."); }
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ConfigValidationError("Configuration payload must be an object.");
  return body as Record<string, unknown>;
}

export function importOptions(body: Record<string, unknown>, defaultMode: "merge" | "sync" = "merge"): { mode: "merge" | "sync"; dryRun: boolean } {
  const mode = body.mode ?? defaultMode;
  if (mode !== "merge" && mode !== "sync") throw new ConfigValidationError("Import mode must be merge or sync.");
  if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw new ConfigValidationError("dryRun must be a boolean.");
  return { mode, dryRun: body.dryRun === true };
}
