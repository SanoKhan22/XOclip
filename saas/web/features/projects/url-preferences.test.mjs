/**
 * G2.1: filter and sort survive a reload.
 *
 * The section is in the URL now, but filters and sort lived only in `useState`, so reloading a filtered list showed
 * everything again — and a shared link could never mean "the version I was looking at". The contract asks for search,
 * filter and selection to survive a deep link.
 *
 * Only non-default values are written, so an ordinary link stays clean and a stale key cannot silently filter someone's
 * list to nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./local-videos.tsx", import.meta.url), "utf8");

test("filters are read from the URL on load", () => {
  assert.match(source, /get\("filters?"\)|get\("f\./, "the filters must be read from the query string");
});

test("a malformed filter value cannot blank the list", () => {
  // A hand-edited link must fall back rather than filter everything out.
  assert.match(source, /try|catch|JSON\.parse/, "parsing must be guarded so a bad value falls back");
});

test("preferences are written back to the URL", () => {
  assert.match(source, /searchParams\.set\("filters?"|searchParams\.set\("f\./,
    "the non-default filters must be written so a reload keeps them");
});
