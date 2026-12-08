/**
 * G3.2.5 and G3.1.5: when to fall back, and when to refresh an expired URL.
 *
 * Two failures look identical to a creator - "the preview stopped working" - but need opposite responses:
 *
 * - **No canvas or no frame callback**: the browser cannot composite. Fall back to the rendered clip permanently and say
 *   so. Retrying is pointless; the capability will not appear.
 * - **The signed URL expired** (403 after a few minutes): the media is fine, the signature is not. Refresh the grant and
 *   carry on, without losing the edit. This must NOT be treated as a capability failure.
 *
 * Conflating them either permanently degrades a browser that would have recovered, or loops forever on a browser that
 * never can.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { capabilityOf, reactionTo, FALLBACK_NOTE, REFRESH_LIMIT } from "./player-fallback.ts";

const capable = { hasCanvas: true, hasFrameCallback: true };

test("a capable browser composites locally", () => {
  assert.equal(capabilityOf(capable), "local");
});

test("no canvas means fall back, not retry", () => {
  assert.equal(capabilityOf({ hasCanvas: false, hasFrameCallback: true }), "fallback");
});

test("no frame callback still composites, just less finely", () => {
  // requestAnimationFrame covers this; captions do not need per-frame accuracy.
  assert.equal(capabilityOf({ hasCanvas: true, hasFrameCallback: false }), "local");
});

test("an expired URL asks for a refresh rather than falling back", () => {
  assert.equal(reactionTo({ status: 403, refreshes: 0 }), "refresh");
});

test("a network failure also asks for a refresh", () => {
  assert.equal(reactionTo({ status: 0, refreshes: 0 }), "refresh");
});

test("refreshing is bounded, so a genuinely dead URL stops", () => {
  assert.equal(reactionTo({ status: 403, refreshes: REFRESH_LIMIT }), "fallback");
});

test("a media decode failure falls back rather than refreshing", () => {
  // 4xx that is not 403 means the bytes are not what we think; another URL will not help.
  assert.equal(reactionTo({ status: 404, refreshes: 0 }), "fallback");
});

test("a 5xx is retried, because it is the server's moment not the clip", () => {
  assert.equal(reactionTo({ status: 503, refreshes: 0 }), "refresh");
});

test("the fallback states what the creator gained and lost", () => {
  // "Preview unavailable" is not useful. The note says the rendered clip is shown and edits still save.
  assert.match(FALLBACK_NOTE, /rendered/i);
  assert.match(FALLBACK_NOTE, /still saves|save/i);
});
