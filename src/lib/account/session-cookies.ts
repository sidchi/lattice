/**
 * NextAuth v4 stores the session JWT in `next-auth.session-token`, prefixed `__Secure-` over
 * HTTPS, and splits a token larger than ~4 KB into numbered chunks (`.0`, `.1`, ...). All of
 * these names are session cookies; the CSRF and callback-URL cookies are not.
 */
const SESSION_COOKIE_NAME = /^(?:__Secure-)?next-auth\.session-token(?:\.\d+)?$/;

type CookieJar = {
  getAll(): { name: string }[];
  delete(name: string): unknown;
};

/**
 * Removes the visitor's session cookie(s) from the response. Used after account deletion so the
 * browser stops presenting a token for a user that no longer exists. Other browsers still hold
 * theirs; `getCurrentUser` covers those by checking the user row (see src/auth.ts).
 */
export function clearSessionCookies(jar: CookieJar): number {
  const names = jar
    .getAll()
    .map((cookie) => cookie.name)
    .filter((name) => SESSION_COOKIE_NAME.test(name));
  for (const name of names) jar.delete(name);
  return names.length;
}
