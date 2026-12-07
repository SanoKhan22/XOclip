import { strict as assert } from "node:assert";
import { test } from "node:test";

import { acquisitionCard, describeAcquisition, submitBlocked } from "./twitch-acquisition.mjs";

/**
 * What the Twitch source card should say, and what its button should do.
 *
 * Goals.md G1.3 D5 needs "real empty, pending and failed states". The decision is extracted here so it can be
 * tested without a browser; the rendering itself is not covered by any test in this tree and that gap is
 * recorded rather than hidden.
 *
 * The rule that matters: the button must never do the wrong thing in a state the creator can meet. Submitting
 * while a download runs starts a second one; offering no way forward after a failure strands the creator.
 */

test("nothing started: the card invites a submit", () => {
  const card = acquisitionCard({ state: "empty" });
  assert.equal(card.action, "submit");
  assert.equal(card.showSpinner, false);
  // No message: the submit button is the instruction. A line of text above it would be noise on a fresh card.
  assert.equal(card.message, "");
});

test("fetching: the card shows progress and forbids a second submit", () => {
  const card = acquisitionCard({ state: "pending" });
  assert.equal(card.action, "none");
  assert.equal(card.showSpinner, true);
  assert.ok(/fetch|twitch/i.test(card.message), card.message);
});

test("fetching is never submit-blocked into a retry", () => {
  // Retrying here would start a second download for a recording already being fetched.
  const card = acquisitionCard({ state: "pending" });
  assert.equal(card.retryable, false);
});

test("failed: the card offers a retry and repeats the reason", () => {
  const card = acquisitionCard({ state: "failed", reason: "This recording could not be fetched." });
  assert.equal(card.action, "retry");
  assert.equal(card.retryable, true);
  assert.equal(card.message, "This recording could not be fetched.");
});

test("failed without a reason still offers a retry with a usable message", () => {
  // The API always sends one, but a card that renders an empty paragraph is worse than a generic line.
  const card = acquisitionCard({ state: "failed", reason: null });
  assert.equal(card.action, "retry");
  assert.ok(card.message.length > 0);
});

test("ready: the card moves on rather than asking again", () => {
  const card = acquisitionCard({ state: "ready" });
  assert.equal(card.action, "none");
  assert.equal(card.showSpinner, false);
  assert.equal(card.retryable, false);
});

test("an unknown state is treated as empty, not as an error", () => {
  // A server that grows a new state should not leave the creator staring at a failure.
  const card = acquisitionCard({ state: "something-new" });
  assert.equal(card.action, "submit");
});

test("a missing status is treated as empty", () => {
  assert.equal(acquisitionCard(null).action, "submit");
});

test("submit is blocked while previewing or fetching", () => {
  assert.equal(submitBlocked({ previewing: true, acquisition: { state: "empty" } }), true);
  assert.equal(submitBlocked({ previewing: false, acquisition: { state: "pending" } }), true);
  assert.equal(submitBlocked({ previewing: false, acquisition: { state: "ready" } }), true);
});

test("submit is allowed with a preview and nothing in flight", () => {
  assert.equal(submitBlocked({ previewing: false, acquisition: { state: "empty" } }), false);
  // A failed acquisition may be retried, which is a submit from the button's point of view.
  assert.equal(submitBlocked({ previewing: false, acquisition: { state: "failed" } }), false);
});

test("the description names the recording, so a card is not generic", () => {
  const text = describeAcquisition({ state: "pending" }, "My stream");
  assert.ok(text.includes("My stream"), text);
});

/**
 * A fetched recording becomes a job (Goals.md G1.3 D5, found by the owner using it).
 *
 * The card said "This recording is ready. Choose Make clips." and there was **no path to that**: nothing
 * consumed the acquired `source_id`, so a creator who fetched a VOD could never make clips from it. The
 * database proved it — no `twitch_vod` upload and no job from one, ever.
 *
 * The contract already existed: `POST /jobs` takes `{ source_id, creator_id, options }`, and an acquired
 * source is already a `ready` upload. So the fix is to hand its id to that same call, not to invent a second
 * way of starting a job.
 */

import { acquiredJobBody } from "./twitch-acquisition.mjs";

test("an acquired source becomes a job body with its source id", () => {
  assert.deepEqual(acquiredJobBody({ state: "ready", source_id: "src-1" }, "creator-1", { max_clips: 3 }),
    { source_id: "src-1", creator_id: "creator-1", options: { max_clips: 3 } });
});

test("a creator is optional, because a source can be submitted without one", () => {
  assert.deepEqual(acquiredJobBody({ state: "ready", source_id: "src-1" }, "", {}), { source_id: "src-1", options: {} });
});

test("a recording that is not ready yields no body", () => {
  // `pending` and `failed` have no usable source; submitting would create a job against a missing object.
  assert.equal(acquiredJobBody({ state: "pending" }, "c", {}), null);
  assert.equal(acquiredJobBody({ state: "failed" }, "c", {}), null);
  assert.equal(acquiredJobBody(undefined, "c", {}), null);
  assert.equal(acquiredJobBody({ state: "ready", source_id: null }, "c", {}), null);
});

test("a ready recording with a source id yields a body", () => {
  assert.deepEqual(acquiredJobBody({ state: "ready", source_id: "src-2" }, "c", { captions: true }),
    { source_id: "src-2", creator_id: "c", options: { captions: true } });
});
