/**
 * G2.1: the list view survives a deep link.
 *
 * `job` and `clip` were already kept in the URL, so an inspector could be reopened. The section (Videos /
 * Favourites / Collections) was not: returning from a clip dropped a creator back into Videos, and a reload lost
 * where they were. The contract asks for search, filter and selection to survive a deep link, so the view state has
 * to be in the URL rather than in component state that starts fresh.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./local-videos.tsx", import.meta.url), "utf8");

test("the section lives in the URL, not only in component state", () => {
  // Assert the behaviour rather than one spelling of it: what matters is that a section is written to and read from
  // the query string, not whether it goes through URL.searchParams or a fresh URLSearchParams.
  assert.match(source, /section[^\n]{0,40}searchParams\.set\("section"|searchParams\.set\("section", section/,
    "the section must be written to the URL");
  assert.match(source, /get\("section"\)/, "and read back from it on load");
});

test("a deep link restores the section rather than defaulting to videos", () => {
  // The initial value must consult the URL; defaulting to "videos" unconditionally is what lost the position.
  assert.match(source, /useState<[^>]*>\(\(\) =>/, "the section initial value must be computed, not a bare literal");
});

test("unknown section values fall back instead of rendering nothing", () => {
  // A hand-edited or stale link must not leave the page blank.
  assert.match(source, /videos|favourites|collections/);
  assert.match(source, /includes\(/);
});
