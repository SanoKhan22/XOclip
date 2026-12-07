/**
 * A page cursor must say whether more rows exist, not guess it from the page being full.
 *
 * `listPage` derived `next_cursor` as `rows.length === pageSize ? last id : null`. With exactly 20 rows and a page
 * size of 10, page 2 is full and the client asks for page 3, gets an empty page, and stops - which works but costs a
 * wasted round trip. The real defect is the opposite case: a final page that is exactly full reports a cursor, so the
 * UI shows a "load more" that resolves to nothing. Neither is a duplicate, but both are wrong, and the server already
 * knows the answer.
 *
 * The fix is for the server to state it: `{ jobs, next_cursor }` where `next_cursor` is null when there is nothing
 * more, and for the client to stop inferring.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./hosted-library.ts", import.meta.url), "utf8");

test("the client does not infer next_cursor from page fullness", () => {
  assert.doesNotMatch(
    source,
    /next_cursor:\s*rows\.length\s*===\s*pageSize/,
    "inferring the cursor from `rows.length === pageSize` invents a page that may not exist",
  );
});

test("the client reads next_cursor from the server response", () => {
  assert.match(source, /next_cursor/, "the client must consume the server's answer");
  assert.match(source, /Page\b/, "there should be a page type carrying jobs and next_cursor");
});

test("the page type allows a null cursor", () => {
  assert.match(source, /next_cursor:\s*string\s*\|\s*null/, "the last page must be expressible");
});
