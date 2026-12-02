import { auth } from "@/lib/api";
import { SocialFeedValidationError } from "./types";

export async function requireFeedManager() {
  const gate = await auth("editor");
  return gate;
}

export function socialFailure(error: unknown): Response {
  if (error instanceof SocialFeedValidationError) {
    return Response.json({ error: error.message, message_key: error.message, code: 400 }, { status: 400 });
  }
  const message = error instanceof Error ? error.message : "";
  if (message === "Unauthorized") return Response.json({ error: "Unauthorized", code: 401 }, { status: 401 });
  if (message === "Forbidden") return Response.json({ error: "Forbidden", code: 403 }, { status: 403 });
  if (message) return Response.json({ error: message, code: 400 }, { status: 400 });
  return Response.json({ error: "Unable to complete this request.", code: 500 }, { status: 500 });
}
