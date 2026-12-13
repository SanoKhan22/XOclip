/**
 * Letter grades for the score panel.
 *
 * The owner asked for the four dimension lines to become grades instead of four sentences, because the panel took too much
 * room. The bands are his: A from 90, B from 70, C from 50, and everything below 50 is D.
 *
 * These tests pin the BOUNDARIES, because an off-by-one here is invisible on screen - a clip at exactly 70 reading "C"
 * instead of "B" looks like a different judgement, not a bug.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gradeOf, gradeOfDimension } from "./breakdown-grade.ts";

test("the four bands, at the boundaries the owner set", () => {
  // Stated as the owner stated it: "below 50 is D", so 50 itself is C, not D.
  assert.equal(gradeOf(100), "A");
  assert.equal(gradeOf(90), "A", "90 is the bottom of A, not the top of B");
  assert.equal(gradeOf(89), "B");
  assert.equal(gradeOf(70), "B", "70 is the bottom of B, not the top of C");
  assert.equal(gradeOf(69), "C");
  assert.equal(gradeOf(50), "C", "50 is C - the owner said BELOW 50 is D");
  assert.equal(gradeOf(49), "D", "49 is the first D");
  assert.equal(gradeOf(0), "D", "a zero is a D, not a missing grade");
});

test("every whole number from 0 to 100 gets a grade, and none is undefined", () => {
  // A hole in this range would render as "undefined" inside the panel, which is the one outcome worse than a wrong letter.
  for (let score = 0; score <= 100; score += 1) {
    const grade = gradeOf(score);
    assert.ok(["A", "B", "C", "D"].includes(grade), `${score} produced ${grade}`);
  }
});

test("a dimension score is /10, so it is converted before it is graded", () => {
  // The dimensions arrive as 0-10 and the bands are defined on 0-100. Grading a 9 against a 90 threshold without converting
  // would make every dimension a D - the bug this conversion exists to prevent.
  assert.equal(gradeOfDimension(10), "A");
  assert.equal(gradeOfDimension(9), "A");
  assert.equal(gradeOfDimension(8), "B");
  assert.equal(gradeOfDimension(7), "B");
  assert.equal(gradeOfDimension(6), "C");
  assert.equal(gradeOfDimension(5), "C", "5/10 is 50/100, which is C");
  assert.equal(gradeOfDimension(4), "D", "4/10 is 40/100, which is the first D");
  assert.equal(gradeOfDimension(0), "D");
});

test("grades for the real corpus match the totals the API stored", () => {
  // Taken from xoclip.clip_artifacts: the totals actually in the database, so a later band change has to argue with real
  // data rather than with a hypothetical.
  const stored = [89, 89, 88, 86, 86, 85, 85, 84, 84, 82, 82, 81, 81, 79];
  const counts = {};
  for (const total of stored) counts[gradeOf(total)] = (counts[gradeOf(total)] ?? 0) + 1;
  assert.deepEqual(counts, { B: 14 }, "on this data every judged clip is a B - no A was reached");

  // And the loudness fallback, which the API stores as exactly 50.
  assert.equal(gradeOf(50), "C");
});

test("an unrecognised input is treated as the worst band, never as a pass", () => {
  // These arrive from JSON, so a string or a null is possible. Guessing "A" for junk would flatter a clip that was never
  // judged; the unjudged case is handled separately by the caller, which does not print a grade at all.
  assert.equal(gradeOf(Number.NaN), "D");
  assert.equal(gradeOf(-5), "D");
  assert.equal(gradeOf(140), "A", "above the scale clamps to the top rather than overflowing the bands");
});

test("every grade has a colour, and every colour it names is actually defined", () => {
  // Found in review: the B band used `var(--primary)`, which is not defined anywhere in globals.css. It looked correct only
  // because an undefined var falls back to the inherited colour - so B was the ink colour by accident, and any future theme
  // change would have moved it silently. This asserts the token exists rather than trusting that it renders.
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  for (const grade of ["A", "B", "C", "D"]) {
    assert.match(css, new RegExp(`\\.studio-inspector-dim-grade\\[data-grade="${grade}"\\] \\{ color: var\\(--[a-z-]+\\); \\}`),
      `grade ${grade} has no colour rule`);
  }
  // Collect every `var(--token)` the grade rules use and confirm each one is declared as `--token:` somewhere.
  const used = [...css.matchAll(/studio-inspector-(?:dim|total)-grade\[data-grade="[A-D]"\] \{ color: var\((--[a-z-]+)\)/g)]
    .map((m) => m[1]);
  assert.ok(used.length >= 8, `expected 4 dim + 4 total rules, found ${used.length}`);
  for (const token of new Set(used)) {
    assert.match(css, new RegExp(`${token}:`), `${token} is used by a grade rule but never defined`);
  }
});
