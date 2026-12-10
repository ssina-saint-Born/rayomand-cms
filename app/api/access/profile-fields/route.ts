import { ok, fail, readBody, auth } from "@/lib/api";
import {
  createProfileField,
  deleteProfileField,
  listProfileFields,
  updateProfileField,
  type ProfileFieldInput,
} from "@/lib/access/profile-fields/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Owner-side management of the custom profile fields. Only an administrator
 * may change what the site asks its visitors for.
 *
 * `?audience=register|dashboard` narrows the list to what one screen shows.
 */
export async function GET(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const audience = new URL(req.url).searchParams.get("audience");
  const fields = await listProfileFields();
  const filtered =
    audience === "register" ? fields.filter((f) => f.on_register)
      : audience === "dashboard" ? fields.filter((f) => f.on_dashboard)
        : fields;
  return ok({ fields: filtered });
}

export async function POST(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const body = await readBody(req);
  const input: ProfileFieldInput = {
    label: String(body.label || ""),
    kind: String(body.kind || "text") as ProfileFieldInput["kind"],
    help_text: String(body.help_text || ""),
    required: body.required === true,
    on_register: body.on_register !== false,
    on_dashboard: body.on_dashboard !== false,
    choices: Array.isArray(body.choices) ? body.choices.map((c: unknown) => String(c)) : undefined,
  };
  try {
    return ok(await createProfileField(input), 201);
  } catch (error) {
    return fail((error as Error).message);
  }
}

export async function PATCH(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const body = await readBody(req);
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return fail("A field id is required.");
  try {
    return ok(await updateProfileField(id, {
      label: body.label === undefined ? undefined : String(body.label),
      kind: body.kind === undefined ? undefined : (String(body.kind) as ProfileFieldInput["kind"]),
      help_text: body.help_text === undefined ? undefined : String(body.help_text),
      required: body.required === undefined ? undefined : body.required === true,
      on_register: body.on_register === undefined ? undefined : body.on_register !== false,
      on_dashboard: body.on_dashboard === undefined ? undefined : body.on_dashboard !== false,
      choices: body.choices === undefined ? undefined : body.choices.map((c: unknown) => String(c)),
    }));
  } catch (error) {
    return fail((error as Error).message);
  }
}

export async function DELETE(req: Request) {
  const { res } = await auth("administrator");
  if (res) return res;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return fail("A field id is required.");
  const fields = await listProfileFields();
  await deleteProfileField(id);
  // Answers for a removed field are no longer reachable, so drop them rather
  // than leaving data behind that nothing reads.
  const removed = fields.find((f) => f.id === id);
  if (removed) {
    const { getDb } = await import("@/lib/db");
    await getDb().execute("DELETE FROM user_meta WHERE key=$1", `profile_${removed.key}`);
  }
  return ok({ deleted: id });
}
