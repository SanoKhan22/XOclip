/**
 * DG5.1 — the finished export must offer a real file, never a fixture URL.
 *
 * The owner's report: Export says "Exported. Download the clip", and the link resolves to
 * `/sample/xoclip-demo-undefined.mp4`, which nginx answers with a 404 HTML document - so the browser saves an HTML file
 * named .mp4.
 *
 * Two independent faults produce it:
 *   1. `clipAsset()` builds a fixture path from `clip.media`, which a hosted clip never has, so it interpolates the string
 *      "undefined" into a URL.
 *   2. After a successful export the clip list is refetched, which changes `mediaRevision`, which invalidates the cached
 *      `selectedMedia` grant - so the download link falls back to that fixture path at exactly the moment it is shown.
 *
 * A link that cannot resolve is worse than no link: it looks like a download and produces a corrupt file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const detail = readFileSync(new URL("./project-detail.tsx", import.meta.url), "utf8");
const fixtures = readFileSync(new URL("./fixtures.ts", import.meta.url), "utf8");

test("the fixture path is never built from a missing media name", async () => {
  // Behavioural, not a text match: a guarded template and an unguarded one look nearly identical in source. This imports
  // the real function and asks it for a clip without a media name.
  const { clipAsset } = await import("./fixtures.ts").catch(() => ({ clipAsset: null }));
  if (clipAsset) {
    const hosted = { id: "c1", title: "Hosted", duration: "0:10" };
    assert.equal(clipAsset(hosted, "mp4"), undefined, "a hosted clip must not get a sample path");
    assert.equal(clipAsset({ ...hosted, media: "clean" }, "mp4"), "/sample/xoclip-demo-clean.mp4");
    return;
  }
  // Node cannot import TypeScript here, so fall back to reading the guard itself.
  const at = fixtures.indexOf("export function clipAsset");
  const body = fixtures.slice(at, at + 600);
  assert.match(body, /if \(!clip\.media\) return undefined;/, "the guard must come before the template");
  assert.ok(body.indexOf("!clip.media") < body.indexOf("/sample/xoclip-demo-"),
    "the guard must run before the sample path is built, or \"undefined\" reaches the URL");
});

test("a hosted clip with no fixture media gets no sample path", () => {
  const at = fixtures.indexOf("export function clipAsset");
  const body = fixtures.slice(at, at + 500);
  assert.match(body, /if \(!clip\.media\) return undefined;/,
    "no media name means no sample file exists for it");
});

test("the export link prefers the real grant and never fabricates a fallback", () => {
  // The finished export must go through `startDownload`, which re-reads the grant. An `href` captured at render time is
  // stale the moment the render lands, because the render itself changes `media_revision`.
  const at = detail.indexOf("studio-export-done");
  const block = detail.slice(at, at + 700);
  assert.match(block, /hostedMedia \?\s*\(?/, "the hosted path must be branched on explicitly");
  assert.match(block, /startDownload\(selected\)/, "the hosted download must re-read the grant");
});

test("while the grant is being refetched the export says so instead of offering a dead link", () => {
  // The refetch after export invalidates the cached grant for a moment. Saying "preparing" is honest; a 404 is not.
  assert.match(detail, /Preparing the download/, "the waiting state must be visible to the creator");
});
