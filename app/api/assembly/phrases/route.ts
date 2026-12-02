import { fail, ok, readBody } from "@/lib/api";
import { getLocale } from "@/lib/i18n-server";
import { assemblyViewer } from "@/lib/assembly/api-guard";
import { groupCan } from "@/lib/assembly/permissions";
import {
  AssemblyPhraseValidationError,
  deleteAssemblyPhrase,
  getAssemblyPhraseMap,
  listAssemblyPhrases,
  parseAssemblyPhraseLocale,
  saveAssemblyPhrase,
  validateAssemblyPhraseKey,
  validateAssemblyPhraseValue,
} from "@/lib/assembly/phrases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireManageSettings(): Promise<Response | null> {
  const { viewer, user } = await assemblyViewer();
  if (!user) return fail("Unauthorized", 401);
  if (!(await groupCan(viewer, "manage_settings"))) return fail("Forbidden", 403);
  return null;
}

function phraseFailure(error: unknown): Response {
  if (error instanceof AssemblyPhraseValidationError) return fail(error.message, 400);
  throw error;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const locale = parseAssemblyPhraseLocale(url.searchParams.get("locale") || getLocale());
    const phrases = await listAssemblyPhrases(locale);
    return ok({ locale, phrases, values: await getAssemblyPhraseMap(locale) });
  } catch (error) {
    return phraseFailure(error);
  }
}

export async function POST(req: Request) {
  const denied = await requireManageSettings();
  if (denied) return denied;
  try {
    const body = await readBody(req);
    const action = String(body.action || "save").toLowerCase();
    const locale = parseAssemblyPhraseLocale(body.locale || body.language || getLocale());
    if (["delete", "remove"].includes(action)) {
      const key = validateAssemblyPhraseKey(body.key || body.phrase_key);
      const deleted = await deleteAssemblyPhrase(locale, key);
      return ok({ deleted });
    }
    if (!["save", "create", "update", "upsert"].includes(action)) return fail("Unknown phrase action", 400);
    const key = validateAssemblyPhraseKey(body.key || body.phrase_key);
    const value = validateAssemblyPhraseValue(body.value || body.phrase_value);
    return ok({ phrase: await saveAssemblyPhrase(locale, key, value) });
  } catch (error) {
    return phraseFailure(error);
  }
}

export async function DELETE(req: Request) {
  const denied = await requireManageSettings();
  if (denied) return denied;
  try {
    const url = new URL(req.url);
    const locale = parseAssemblyPhraseLocale(url.searchParams.get("locale") || getLocale());
    const key = validateAssemblyPhraseKey(url.searchParams.get("key") || url.searchParams.get("phrase_key"));
    return ok({ deleted: await deleteAssemblyPhrase(locale, key) });
  } catch (error) {
    return phraseFailure(error);
  }
}
