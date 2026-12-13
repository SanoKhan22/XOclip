/**
 * Letter grades for the score panel.
 *
 * The owner asked for the four dimension lines to become grades, because four sentences took too much room in the dialog.
 * The bands are his, in his words: "below 50 is D". So 50 itself is a C, and D starts at 49 and runs down to zero.
 *
 * Two scales meet here and must not be confused:
 *   - a clip's TOTAL is 0-100, which is the scale the bands are defined on;
 *   - a single DIMENSION is 0-10.
 * `gradeOf` takes the 0-100 total, `gradeOfDimension` takes the 0-10 dimension, and the second converts before grading. Grading
 * a dimension of 9 against a floor of 90 is the mistake this split exists to prevent: it would make every dimension a D.
 *
 * Why a grade at all, when the number is already on screen: the number is precise about something that is not precise. 86
 * and 88 are the same judgement, and printing both invites a creator to read a difference that is not there. A letter is
 * honest about the resolution the model actually has.
 */

export type Grade = "A" | "B" | "C" | "D";

/** The bands, highest first, each with the score it starts at. */
const BANDS: { floor: number; grade: Grade }[] = [
  { floor: 90, grade: "A" },
  { floor: 70, grade: "B" },
  { floor: 50, grade: "C" },
  { floor: -Infinity, grade: "D" },
];

/**
 * The grade for a 0-100 total.
 *
 * A non-finite input - `NaN` from a malformed JSON field, which is how these arrive - is a D rather than an A. Guessing the
 * top band for junk would flatter a clip nobody judged, and the caller draws no grade at all for an unjudged clip anyway,
 * so the only time this branch is reached is when something already went wrong.
 */
export function gradeOf(score: number): Grade {
  if (!Number.isFinite(score)) return "D";
  // Clamped at the top so a value above the scale lands in A instead of running off the end of the bands.
  const pct = Math.min(100, score);
  for (const band of BANDS) if (pct >= band.floor) return band.grade;
  return "D";
}

/** The grade for a 0-10 dimension score. The dimension is converted to the total's scale before it is graded. */
export function gradeOfDimension(score: number): Grade {
  if (!Number.isFinite(score)) return "D";
  return gradeOf(score * 10);
}
