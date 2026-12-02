import { fail } from "@/lib/api";
import { notifyIndexNowPublish } from "./indexnow";
import type { DiscoveryEntityKind } from "./types";

const MAX_BODY_BYTES = 1024 * 1024;

export function validateMutationRequest(req: Request): Response | null {
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail("Forbidden", 403);
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const requestUrl = new URL(req.url);
      if (originUrl.host !== requestUrl.host) return fail("Forbidden", 403);
    } catch {
      return fail("Forbidden", 403);
    }
  }
  return null;
}

export async function attachIndexNowPublishResult(
  response: Response,
  kind: DiscoveryEntityKind,
  id: number | undefined,
  previousStatus: string | null,
  currentStatus?: string,
): Promise<Response> {
  if (!response.ok) return response;
  let payload: any;
  try { payload = await response.clone().json(); } catch { return response; }
  const status = currentStatus ?? payload?.status;
  const entityId = id ?? Number(payload?.id);
  if (status !== "publish" || previousStatus === "publish" || !Number.isSafeInteger(entityId) || entityId <= 0) return response;
  const result = await notifyIndexNowPublish(kind, entityId, previousStatus, status);
  return new Response(JSON.stringify({ ...payload, discovery_indexnow: result }), {
    status: response.status,
    headers: response.headers,
  });
}

export async function readDiscoveryBody(req: Request, maxCharacters = MAX_BODY_BYTES): Promise<any> {
  const length = Number(req.headers.get("content-length") || 0);
  if (length > maxCharacters) throw new Error("Request body is too large.");
  const text = await req.text();
  if (text.length > maxCharacters) throw new Error("Request body is too large.");
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new Error("Invalid JSON body."); }
}
