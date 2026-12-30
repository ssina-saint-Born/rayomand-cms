import { fail, ok, readBody } from "@/lib/api";
import { validateMutationRequest } from "@/lib/discovery/http";
import { getPost } from "@/lib/posts";
import { currentUser } from "@/lib/auth";
import { canViewEntity, getEntityAccessContext } from "@/lib/modeling/access";
import { getContentPasswordState, grantContentUnlock, unlockContentPassword } from "@/lib/post-password";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const invalid = validateMutationRequest(req);
  if (invalid) return invalid;
  const body = await readBody(req);
  const id = Number(body.id);
  if (!Number.isSafeInteger(id) || id <= 0) return fail("Not found", 404);
  const post = await getPost(id);
  if (!post || post.status !== "publish") return fail("Not found", 404);
  const user = await currentUser();
  const context = await getEntityAccessContext("posts", post.id);
  if (!context.row || !canViewEntity(user, context)) return fail("Not found", 404);
  const password = String(body.password || "");
  if (!password || password.length > 256) return fail("Enter the content password.", 400);
  const state = await getContentPasswordState(id, req);
  if (!state.protected) return ok({ unlocked: true });
  if (state.unlocked) return ok({ unlocked: true });
  if (!(await unlockContentPassword(id, password, state))) return fail("Incorrect password.", 400);
  grantContentUnlock(state.version);
  return ok({ unlocked: true });
}
