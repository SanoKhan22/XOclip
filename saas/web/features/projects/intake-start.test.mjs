/**
 * `start()` must send the chosen window AND the recipe to the job.
 *
 * Measured live before this: pasting a 337-minute Twitch VOD showed Options with a 0–20 minute default, but the job
 * it created stored `range_start: null, range_end: null` and default `min_len: 15`. The reason was visible in the
 * code, not the UI: `start()` forwarded the window to `POST /public/twitch-vod/jobs` (which imports the source) but
 * then called `POST /jobs` with `{ source_id }` alone - so no options reached the job at all, and an already-imported
 * source was reused regardless of the window asked for.
 */
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const source = readFileSync(new URL("./hosted-intake.tsx", import.meta.url), "utf8");

test("the job request carries the recipe, not only a source id", () => {
  const call = source.slice(source.indexOf("`${endpoint}/jobs`"));
  const body = call.slice(0, call.indexOf("});"));
  assert.match(body, /source_id/);
  assert.match(body, /options/, "the job must be admitted with the recipe the creator chose");
});

test("the chosen window reaches the job options", () => {
  // Without this the Options range is decorative: it affects only the import, never the clips.
  assert.match(source, /range_start/, "the chosen start must be forwarded");
  assert.match(source, /range_end/, "the chosen end must be forwarded");
});

test("the import request carries the window the creator chose", () => {
  // The server scopes its reuse lookup by window (uploads.acquiring_active_for), so the client only has to send the
  // window it actually intends. Without it, an older source for the same recording is reused invisibly.
  const call = source.slice(source.indexOf("/v1/public/twitch-vod/jobs"));
  const body = call.slice(0, call.indexOf("}) )"));
  assert.match(body, /start_seconds/, "the import must name the window start");
  assert.match(body, /end_seconds/, "the import must name the window end");
});
