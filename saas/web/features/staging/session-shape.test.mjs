import { strict as assert } from "node:assert";
import { test } from "node:test";

import { sessionUser } from "./session-shape.mjs";

/**
 * A session without a user must not crash the dashboard.
 *
 * Found by running the gate against a real API: `session?.user.id` guards `session` but not `user`, so a stored
 * token that decodes to no user threw `TypeError: Cannot read properties of undefined (reading 'id')` from
 * inside a React chunk. The whole page failed to render — `main` did not exist — and every route measured zero
 * content. That is a white screen for a creator with a stale token, not a graceful sign-out.
 */

test("a normal session yields its user id", () => {
  assert.equal(sessionUser({ access_token: "t", user: { id: "u1" } }), "u1");
});

test("no session yields no user rather than throwing", () => {
  assert.equal(sessionUser(null), undefined);
  assert.equal(sessionUser(undefined), undefined);
});

test("a session with no user object does not throw", () => {
  // The case that broke: a token was present but carried no user.
  assert.equal(sessionUser({ access_token: "t" }), undefined);
});

test("a user without an id does not throw", () => {
  assert.equal(sessionUser({ access_token: "t", user: {} }), undefined);
});

test("an empty string id is treated as no user", () => {
  // A blank id would be sent as a query parameter and produce a confusing empty-profile request.
  assert.equal(sessionUser({ user: { id: "" } }), undefined);
});
