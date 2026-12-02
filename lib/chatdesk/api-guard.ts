import { auth } from "@/lib/api";
import { ChatDeskValidationError } from "./types";

export async function requireChatDeskManager() {
  return auth("editor");
}

export function chatDeskFailure(error: unknown): Response {
  if (error instanceof ChatDeskValidationError) {
    return Response.json({ error: error.message, message_key: error.message, code: 400 }, { status: 400 });
  }
  const message = error instanceof Error ? error.message : "";
  if (message) return Response.json({ error: message, code: 400 }, { status: 400 });
  return Response.json({ error: "Unable to complete this request.", code: 500 }, { status: 500 });
}
