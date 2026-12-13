/**
 * Letter grades for the score panel.
 *
 * The owner asked for the four explanation lines to become grades, because they took too much room. He then fixed the
 * ladder: "90-100 A+, 85 to 89 A, 80 to 84 B+, . . . go with that". So the bands are a fixed FIVE points wide, laid out
 * from the top down:
 *
 *   A+  90-100      A   85-89       B+  80-84       B   75-79
 *   C+  70-74       C   65-69       D+  60-64       D   0-59
 *
 * The ladder has eight labels and five-point steps, so it reaches down to 60 and then runs out. His earlier rule - "50 or
 * less is D till zero" - settles the remainder: D is the floor and absorbs everything below it rather than the panel
 * printing nothing for a weak clip.
 *
 * These tests pin the BOUNDARIES, because an off-by-one here is invisible on screen: a clip at exactly 85 reading "B+"
 * instead of "A" looks like a different judgement, not a bug.
 */
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeOf, gradeOfDimension } from "./breakdown-grade.ts";

test("the five-point ladder, at every boundary", () => {
  // Written as data, so an edit that moves one floor cannot leave another silently behind.
  const expect = [
    [100, "A+"], [90, "A+"], [89, "A"], [85, "A"],
    [84, "B+"], [80, "B+"], [79, "B"], [75, "B"],
    [74, "C+"], [70, "C+"], [69, "C"], [65, "C"],
    [64, "D+"], [60, "D+"], [59, "D"], [0, "D"],
  ];
  for (const [score, grade] of expect) assert.equal(gradeOf(score), grade, `${score} should be ${grade}`);
});

test("the ladder starts at 90, so 89 is an A and not an A+", () => {
  // The one-point difference that moved when the rule changed from "top five of each band" to "five-point bands". Worth its
  // own test because it is the boundary most likely to be re-derived wrongly from memory.
  assert.equal(gradeOf(90), "A+");
  assert.equal(gradeOf(89), "A");
  assert.equal(gradeOf(85), "A", "85 is the bottom of the A band");
  assert.equal(gradeOf(84), "B+");
  assert.equal(gradeOf(80), "B+", "80 is the bottom of the B+ band");
});

test("the ladder runs out of letters, so D absorbs everything below it", () => {
  // Eight labels at five points each reach down to 60. Below that there is no next letter, and his earlier rule was "50 or
  // less is D till zero", so D is the floor and catches the whole remainder rather than leaving a clip ungraded.
  for (const score of [59, 55, 50, 49, 30, 1, 0]) {
    assert.equal(gradeOf(score), "D", `${score} must be a D rather than ungraded`);
  }
});

test("every whole number from 0 to 100 gets a grade, and none is undefined", () => {
  // A hole in this range would render as "undefined" inside the panel, which is the one outcome worse than a wrong letter.
  const valid = ["A+", "A", "B+", "B", "C+", "C", "D+", "D"];
  for (let score = 0; score <= 100; score += 1) {
    const grade = gradeOf(score);
    assert.ok(valid.includes(grade), `${score} produced ${grade}`);
  }
});

test("every grade is reachable from the total", () => {
  // The ladder should use all eight labels. A band nobody can reach is a band that will drift out of sync with the rest.
  const reached = new Set();
  for (let score = 0; score <= 100; score += 1) reached.add(gradeOf(score));
  assert.deepEqual([...reached].sort(), ["A", "A+", "B", "B+", "C", "C+", "D", "D+"]);
});

test("a dimension score is /10, so it is converted before it is graded", () => {
  // The dimensions arrive as 0-10 and the ladder is defined on 0-100. Grading a 9 against a floor of 90 without converting
  // would make every dimension a D - the bug this conversion exists to prevent.
  assert.equal(gradeOfDimension(10), "A+", "10/10 is 100");
  assert.equal(gradeOfDimension(9), "A+", "9/10 is 90, which is the bottom of A+");
  assert.equal(gradeOfDimension(8), "B+", "8/10 is 80");
  assert.equal(gradeOfDimension(7), "C+", "7/10 is 70");
  assert.equal(gradeOfDimension(6), "D+", "6/10 is 60");
  assert.equal(gradeOfDimension(5), "D", "5/10 is 50, which is inside D");
  assert.equal(gradeOfDimension(4), "D", "4/10 is 40, still D");
  assert.equal(gradeOfDimension(0), "D");
});

test("on a /10 dimension a five-point band is half a point, so most pluses are unreachable", () => {
  // A real consequence of five-point bands worth pinning, because it is the opposite of what a reader assumes: a band spans
  // 5 points of a 0-100 scale, which is HALF a point of a 0-10 dimension. Dimension scores are whole numbers, so a dimension
  // lands only on the band FLOORS (100, 90, 80, 70, 60, 50...). It reaches D+ at 60 and D at 50, but never C, C+, B or A.
  const reachable = new Set();
  for (let d = 0; d <= 10; d += 1) reachable.add(gradeOfDimension(d));
  assert.deepEqual([...reachable].sort(), ["A+", "B+", "C+", "D", "D+"],
    "a /10 dimension can only reach the band floors");
});

test("grades for the real corpus, from the totals actually stored", () => {
  // From xoclip.clip_artifacts: the judged totals in the database. Under the ladder these span two bands, which is the point
  // of a finer scale - the old four-band rule put all of them in B.
  const stored = [89, 89, 88, 86, 86, 85, 85, 84, 84, 82, 82, 81, 81, 79];
  const counts = {};
  for (const total of stored) counts[gradeOf(total)] = (counts[gradeOf(total)] ?? 0) + 1;
  // Seven clips at 85-89 are A, six at 80-84 are B+, and the single clip at 79 falls below the B+ floor into B.
  assert.deepEqual(counts, { A: 7, "B+": 6, B: 1 }, "85-89 is A, 80-84 is B+, and 79 is a plain B");

  // The loudness fallback is stored as exactly 50, which is a D. The panel draws no grade for those clips at all, because
  // nobody judged them - but if it did, it would read D, which is at least not flattering.
  assert.equal(gradeOf(50), "D");
});

test("an unrecognised input is treated as the worst band, never as a pass", () => {
  // These arrive from JSON, so a string or a null is possible. Guessing "A+" for junk would flatter a clip that was never
  // judged; the unjudged case is handled separately by the caller, which does not print a grade at all.
  assert.equal(gradeOf(Number.NaN), "D");
  assert.equal(gradeOf(-5), "D");
  assert.equal(gradeOf(140), "A+", "above the scale clamps to the top rather than overflowing the ladder");
});

test("every grade has a colour, and every colour it names is actually defined", () => {
  // Found in review: the B band used `var(--primary)`, which is not defined anywhere in globals.css. It looked correct only
  // because an undefined var falls back to the inherited colour - so B was the ink colour by accident, and any future theme
  // change would have moved it silently. This asserts the token exists rather than trusting that it renders.
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  // The selector is a PREFIX match (`[data-grade^="A"]`) because the grades are "A+" and "A". Both the dimension and the
  // total rules must use it, or a plus tier silently falls back to inherited colour.
  for (const band of ["A", "B", "C", "D"]) {
    assert.match(css, new RegExp(`\\.studio-inspector-dim-grade\\[data-grade\\^="${band}"\\] \\{ color: var\\((--[a-z-]+)\\); \\}`),
      `band ${band} has no colour rule`);
    assert.match(css, new RegExp(`\\.studio-inspector-total-grade\\[data-grade\\^="${band}"\\] \\{ color: var\\((--[a-z-]+)\\); \\}`),
      `total band ${band} has no colour rule`);
  }
  // Collect every `var(--token)` the grade rules use and confirm each one is declared as `--token:` somewhere.
  const used = [...css.matchAll(/studio-inspector-(?:dim|total)-grade\[data-grade\^="[A-D]"\] \{ color: var\((--[a-z-]+)\)/g)]
    .map((m) => m[1]);
  assert.ok(used.length >= 8, `expected 4 dim + 4 total rules, found ${used.length}`);
  for (const token of new Set(used)) {
    assert.match(css, new RegExp(`${token}:`), `${token} is used by a grade rule but never defined`);
  }
});

test("the editable clip fields draw no box in any state", () => {
  // The owner asked for this by name: "i donot want to put box around them when i click to edit". An earlier revision gave
  // the description a border on hover and a stronger one plus a filled background on focus, which made the middle column
  // flash into a form the moment it was touched. This asserts the absence, because a border is easy to reintroduce by
  // copying a rule from a neighbouring field.
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  const block = (selector) => {
    const i = css.indexOf(selector);
    assert.ok(i >= 0, `${selector} not found`);
    return css.slice(i, css.indexOf("}", i));
  };
  for (const selector of [
    ".clip-description-field textarea:hover, .clip-description-field textarea:focus",
    ".clip-details-title .studio-title-field input:hover,",
    ".studio-title-field input:hover, .studio-title-field input:focus",
  ]) {
    const rule = block(selector);
    assert.match(rule, /border:\s*0|border-color:\s*transparent/, `${selector} must not draw a border`);
    assert.match(rule, /background:\s*transparent/, `${selector} must not fill a background`);
    assert.doesNotMatch(rule, /border(-color)?:\s*1px|var\(--line/, `${selector} must not use a line colour`);
  }
});
