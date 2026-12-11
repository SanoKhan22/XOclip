/**
 * 4.4.02 — exact clip times can be typed, not only dragged.
 *
 * The clock showed `0:15` and the controls were sliders. A creator who wanted a clip to start at 1:02.5 could not say so.
 * The dangerous failure here is a parser that returns 0 for a typo: that silently trims the clip to the beginning of the
 * video, which looks like the editor losing the edit rather than rejecting it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatClockMs, parseClock, usableTime } from "./clip-time.ts";

test("a time round-trips through the field", () => {
  for (const seconds of [0, 1.5, 62.5, 125.25, 600, 3661.001]) {
    const text = formatClockMs(seconds);
    assert.equal(parseClock(text), seconds, `"${text}" did not round-trip`);
  }
});

test("milliseconds are shown, not rounded away", () => {
  // The old clock printed `0:15` for 15.4, so an exact boundary was unrepresentable.
  assert.equal(formatClockMs(1.25), "0:01.250");
  assert.equal(formatClockMs(62.5), "1:02.500");
});

test("an hour gets a third field", () => {
  assert.equal(formatClockMs(3661.001), "1:01:01.001");
});

test("the plain forms parse", () => {
  assert.equal(parseClock("62.5"), 62.5);
  assert.equal(parseClock("1:02"), 62);
  assert.equal(parseClock("1:02.5"), 62.5);
  assert.equal(parseClock("0:01:02.500"), 62.5);
});

test("a comma decimal separator is accepted", () => {
  // A keyboard set to a European locale types `1:02,5`.
  assert.equal(parseClock("1:02,5"), 62.5);
});

test("nonsense is refused rather than read as zero", () => {
  // The important one: returning 0 here would silently trim the clip to the start of the video.
  for (const bad of ["", "  ", "abc", "1:02:03:04", "-5", "1::2", "1.2.3", "happy"]) {
    assert.equal(parseClock(bad), null, `"${bad}" should be refused`);
  }
});

test("a field above its own range is refused", () => {
  assert.equal(parseClock("1:75"), null, "seconds must be under 60 when there is a minute field");
  assert.equal(parseClock("75:00"), null, "minutes must be under 60 when there is no hour field");
  assert.equal(parseClock("30:00:00"), null, "a 30-hour clip is a typo");
});

test("usableTime refuses a negative and passes a real time", () => {
  assert.equal(usableTime("0:05"), 5);
  assert.equal(usableTime("nope"), null);
});

test("a zero time is usable", () => {
  // The start of the video is a legitimate boundary; only a FAILED parse is null.
  assert.equal(usableTime("0"), 0);
});

test("formatting is stable at the boundaries", () => {
  assert.equal(formatClockMs(0), "0:00.000");
  assert.equal(formatClockMs(59.999), "0:59.999");
  assert.equal(formatClockMs(60), "1:00.000");
});

test("a negative or non-finite input formats as zero rather than NaN", () => {
  // A field showing "NaN:NaN" is worse than one showing the start of the clip.
  assert.equal(formatClockMs(-5), "0:00.000");
  assert.equal(formatClockMs(Number.NaN), "0:00.000");
});
