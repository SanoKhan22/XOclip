/**
 * The parts of a Supabase session the dashboard relies on (Goals.md G1.1 preflight; found by the G0 gate).
 *
 * Kept out of the React module so it can be tested without a browser. A stored session can exist without a
 * user — an expired token, a partial write, or a client that restored only part of the blob — and the previous
 * `session?.user.id` guarded `session` but not `user`, so that case threw inside a React chunk and the whole
 * page failed to render.
 */

/** The signed-in user's id, or `undefined` when there is not one. Never throws. */
export function sessionUser(session) {
  const id = session?.user?.id;
  // An empty id is not a user: it would be sent as a query parameter and fetch an empty profile.
  return typeof id === "string" && id ? id : undefined;
}

/** The bearer token, or an empty string. Never `undefined`, because callers concatenate it. */
export function sessionToken(session) {
  const token = session?.access_token;
  return typeof token === "string" ? token : "";
}
