/**
 * The editor prop must reach the component that renders it.
 *
 * Found live: the editor never appeared in the inspector while typecheck was clean, because ProjectView accepted the
 * prop and then never forwarded it. TypeScript cannot catch that - the parameter is legal and simply unused - so it is
 * pinned here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");

test("ProjectView forwards the editor to ClipReview", () => {
  const call = source.match(/<ClipReview[\s\S]{0,600}?\/>/);
  assert.ok(call, "ClipReview must be rendered");
  assert.match(call[0], /editor=\{editor\}/, "an unforwarded prop renders nothing and typechecks fine");
});

test("ClipReview renders the editor for the selected clip", () => {
  assert.match(source, /editor && selected\.id \? editor\(selected\.id\)/);
});

test("CloudProject supplies the editor", () => {
  assert.match(source, /<ClipEditor/, "the editor must actually be constructed somewhere");
});
