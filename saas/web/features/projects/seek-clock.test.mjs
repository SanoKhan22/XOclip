/**
 * DG2.1 — the two clocks, and the conversion between them.
 *
 * The video element plays the proxy (the source window from `coverage.startUs`). Everything a creator points at is in
 * source seconds. The bug was assigning one to the other.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { sourceToProxy, proxyToSource } from "./player-time.ts";

const US = 1_000_000;
// A clip cut from 00:10 to 00:40 of the source.
const coverage = { startUs: 10 * US, endUs: 40 * US };

test("a source second maps to the proxy's own clock", () => {
  // Source 15s is 5s into the proxy. Assigning 15 directly seeks to source 25s.
  assert.equal(sourceToProxy(15 * US, coverage), 5);
});

test("the start of the source window is the start of the proxy", () => {
  assert.equal(sourceToProxy(10 * US, coverage), 0);
});

test("the round trip is exact", () => {
  for (const sourceSeconds of [10, 12.5, 25, 39.999]) {
    const proxy = sourceToProxy(sourceSeconds * US, coverage);
    assert.equal(proxyToSource(proxy, coverage), Math.round(sourceSeconds * US));
  }
});

test("a clip that starts at zero is unchanged", () => {
  // The case that hid the bug: for a whole-source clip the two clocks agree, so it only showed on trimmed clips.
  const whole = { startUs: 0, endUs: 40 * US };
  assert.equal(sourceToProxy(15 * US, whole), 15);
  assert.equal(proxyToSource(15, whole), 15 * US);
});

test("the drift a missing conversion causes is the clip's start offset", () => {
  // This is the size of the wrong seek, stated so the defect is measurable rather than described.
  const wanted = 15;
  const actualSource = proxyToSource(wanted, coverage); // assigning a source second straight to the proxy
  assert.equal(actualSource / US - wanted, 10, "the wrong seek is off by exactly the clip's start");
});
