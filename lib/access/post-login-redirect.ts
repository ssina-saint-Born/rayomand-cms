/**
 * Single source of truth for where a signed-in caller lands. The normal
 * flow prefers the server-validated `back_url` returned by the authenticate
 * response; the sign-in layout and the "session appeared after page load"
 * recovery both fall back to this constant. Isomorphic — importable from
 * both the client sign-in page and the server sign-in layout.
 */
export const POST_LOGIN_DESTINATION = "/studio";
export function postLoginDestination(backUrl?: string | null): string {
    return backUrl || POST_LOGIN_DESTINATION;
}
