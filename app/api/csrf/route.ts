import { cookies } from "next/headers";
import { CSRF_COOKIE_NAME, csrfCookie, generateCsrfToken, verifyCsrfToken } from "@/lib/security/csrf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Issues a CSRF token to any visitor. The response carries the token as a cookie
 * and in the body; the client echoes it back in the `x-csrf-token` header on
 * every mutating request.
 */
export async function GET() {
  const token = await generateCsrfToken();
  const jar = cookies();
  const current = jar.get(CSRF_COOKIE_NAME)?.value;
  const issued = current && (await verifyCsrfToken(current, current)) === null ? current : token;
  jar.set(CSRF_COOKIE_NAME, issued, csrfCookie());
  return Response.json({ token: issued }, { headers: { "cache-control": "no-store" } });
}