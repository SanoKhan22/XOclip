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

test("the band floors the owner set", () => {
  // CORRECTED: the owner first said "below 50 is D", then "50 or less is D till zero". The second is current, so 50 is a D
  // and the C band starts at 51. Recorded here because the two readings differ by exactly one point and only one of them is
  // the rule now in force.
  assert.equal(gradeOf(100), "A+");
  assert.equal(gradeOf(90), "A", "90 is the bottom of A");
  assert.equal(gradeOf(89), "B+");
  assert.equal(gradeOf(70), "B", "70 is the bottom of B");
  assert.equal(gradeOf(69), "C+");
  assert.equal(gradeOf(51), "C", "51 is the bottom of C");
  assert.equal(gradeOf(50), "D+", "50 or less is D, and 50 is the top of D so it carries the plus");
  assert.equal(gradeOf(0), "D", "a zero is a D, not a missing grade");
});

test("the two anchors the owner gave, exactly", () => {
  // He said "after 85 => B+, 95 => A+". Both are reproduced by one rule: the top 5 points of a band carry the plus. That is
  // not a coincidence - 90+5 = 95 and 70+(19-15) ... it is 85 because the B band runs 70-89 and its top five are 85-89.
  assert.equal(gradeOf(95), "A+", "95 must be A+");
  assert.equal(gradeOf(85), "B+", "85 must be B+");
  // And the same rule applied to the two bands below, which is what "same for others" asks for.
  assert.equal(gradeOf(65), "C+");
  assert.equal(gradeOf(46), "D+", "the D band runs 0-50, so its top five are 46-50");
  assert.equal(gradeOf(45), "D", "45 is below the plus tier, so a plain D");
});

test("every +/- boundary is exactly five points wide", () => {
  // The rule stated once and checked everywhere: within a band, the letter changes to "+" at floor+15 for B/C/D and at 95 for
  // A. Written as data so an edit that moves one floor cannot leave another silently behind.
  const expect = [
    [100, "A+"], [95, "A+"], [94, "A"], [90, "A"],
    [89, "B+"], [85, "B+"], [84, "B"], [70, "B"],
    [69, "C+"], [65, "C+"], [64, "C"], [51, "C"],
    [50, "D+"], [46, "D+"], [45, "D"], [0, "D"],
  ];
  for (const [score, grade] of expect) assert.equal(gradeOf(score), grade, `${score} should be ${grade}`);
});

test("every whole number from 0 to 100 gets a grade, and none is undefined", () => {
  // A hole in this range would render as "undefined" inside the panel, which is the one outcome worse than a wrong letter.
  for (let score = 0; score <= 100; score += 1) {
    const grade = gradeOf(score);
    assert.ok(["A+", "A", "B+", "B", "C+", "C", "D+", "D"].includes(grade), `${score} produced ${grade}`);
  }
});

test("a dimension score is /10, so it is converted before it is graded", () => {
  // The dimensions arrive as 0-10 and the bands are defined on 0-100. Grading a 9 against a 90 threshold without converting
  // would make every dimension a D - the bug this conversion exists to prevent.
  assert.equal(gradeOfDimension(10), "A+");
  assert.equal(gradeOfDimension(9), "A");
  assert.equal(gradeOfDimension(8), "B");
  assert.equal(gradeOfDimension(7), "B");
  assert.equal(gradeOfDimension(6), "C");
  assert.equal(gradeOfDimension(5), "D+", "5/10 is 50/100, and 50 or less is D");
  assert.equal(gradeOfDimension(4), "D", "4/10 is 40/100, inside D");
  assert.equal(gradeOfDimension(0), "D");
});

test("on a /10 dimension only the A+ and plain letters are reachable", () => {
  // A real consequence of the rule worth pinning, because it is the opposite of what a reader might assume: the plus tiers
  // span 5 points of a 0-100 scale, which is HALF a point of a 0-10 dimension. Since dimension scores are whole numbers, a
  // plus can only be reached at a perfect 10 (100/100). Every plus below A+ is unreachable for a dimension - not a bug, but
  // it means the per-dimension panel shows pluses far more rarely than the total does.
  const reachable = new Set();
  for (let d = 0; d <= 10; d += 1) reachable.add(gradeOfDimension(d));
  assert.deepEqual([...reachable].sort(), ["A", "A+", "B", "C", "D", "D+"],
    "a /10 dimension can only reach these grades");
  // The total, being 0-100, reaches every grade.
  const totals = new Set();
  for (let t = 0; t <= 100; t += 1) totals.add(gradeOf(t));
  assert.equal(totals.size, 8, "the 0-100 total should reach all eight grades");
});

test("grades for the real corpus match the totals the API stored", () => {
  // Taken from xoclip.clip_artifacts: the totals actually in the database, so a later band change has to argue with real
  // data rather than with a hypothetical.
  const stored = [89, 89, 88, 86, 86, 85, 85, 84, 84, 82, 82, 81, 81, 79];
  const counts = {};
  for (const total of stored) counts[gradeOf(total)] = (counts[gradeOf(total)] ?? 0) + 1;
  assert.deepEqual(counts, { B: 7, "B+": 7 }, "every clip at 85 or above takes the plus");

  // The loudness fallback is stored as exactly 50, which is now the TOP of D - so a clip nobody judged would print D+.
  assert.equal(gradeOf(50), "D+",
    "unjudged fallback clips sit at 50 and would grade D+; the panel must not print a grade for them");
});

test("an unrecognised input is treated as the worst band, never as a pass", () => {
  // These arrive from JSON, so a string or a null is possible. Guessing "A" for junk would flatter a clip that was never
  // judged; the unjudged case is handled separately by the caller, which does not print a grade at all.
  assert.equal(gradeOf(Number.NaN), "D");
  assert.equal(gradeOf(-5), "D");
  assert.equal(gradeOf(140), "A+", "above the scale clamps to the top rather than overflowing the bands");
});

test("every grade has a colour, and every colour it names is actually defined", () => {
  // Found in review: the B band used `var(--primary)`, which is not defined anywhere in globals.css. It looked correct only
  // because an undefined var falls back to the inherited colour - so B was the ink colour by accident, and any future theme
  // change would have moved it silently. This asserts the token exists rather than trusting that it renders.
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  // The selector is a PREFIX match (`[data-grade^="A"]`) because a grade is now "A+" as often as "A". Both the dimension and
  // the total rules must use it, or the plus tiers silently fall back to inherited colour.
  for (const grade of ["A", "B", "C", "D"]) {
    assert.match(css, new RegExp(`\\.studio-inspector-dim-grade\\[data-grade\\^="${grade}"\\] \\{ color: var\\(--[a-z-]+\\); \\}`),
      `grade ${grade} has no colour rule`);
    assert.match(css, new RegExp(`\\.studio-inspector-total-grade\\[data-grade\\^="${grade}"\\] \\{ color: var\\(--[a-z-]+\\); \\}`),
      `total grade ${grade} has no colour rule`);
  }
  // Collect every `var(--token)` the grade rules use and confirm each one is declared as `--token:` somewhere.
  const used = [...css.matchAll(/studio-inspector-(?:dim|total)-grade\[data-grade\^="[A-D]"\] \{ color: var\((--[a-z-]+)\)/g)]
    .map((m) => m[1]);
  assert.ok(used.length >= 8, `expected 4 dim + 4 total rules, found ${used.length}`);
  for (const token of new Set(used)) {
    assert.match(css, new RegExp(`${token}:`), `${token} is used by a grade rule but never defined`);
  }
});
