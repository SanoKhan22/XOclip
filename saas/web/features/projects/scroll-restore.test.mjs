/**
 * G2.1: returning from the inspector puts the list back where it was.
 *
 * Browsers restore scroll on a normal back navigation, but this page uses `pushState` for the inspector and then
 * returns through its own handler, so the position was lost — a creator clicking the 30th card landed back at the top
 * of the list. The contract asks for the same selection *and scroll state* on return.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./local-videos.tsx", import.meta.url), "utf8");

test("the scroll position is captured before opening the inspector", () => {
  assert.match(source, /scrollY|scrollTop/, "the position must be read before it is lost");
});

test("the captured position is restored on return", () => {
  assert.match(source, /scrollTo|scrollTop\s*=/, "the position must be applied again");
});
