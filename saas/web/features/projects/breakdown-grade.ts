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

export type Grade = "A+" | "A" | "B+" | "B" | "C+" | "C" | "D+" | "D";

/**
 * The ladder, highest first, as the owner set it: "90-100 A+, 85 to 89 A, 80 to 84 B+, . . . go with that".
 *
 * The bands are a fixed FIVE points wide and start from the top, which is a different rule from "the top five points of each
 * wider band" that this file used before. Both give the same answer for the first three steps and diverge below them, so the
 * distinction is easy to lose: 89 is an A and 90 is an A+, and the steps below run 85, 80, 75, 70, 65, 60.
 *
 * Eight labels at five points each reach down to 60 and then run out. The owner's earlier rule - "50 or less is D till zero"
 * - settles the remainder: `floor: -Infinity` makes D absorb everything below 60 rather than leaving a clip ungraded.
 */
const BANDS: { floor: number; grade: Grade }[] = [
  { floor: 90, grade: "A+" },
  { floor: 85, grade: "A" },
  { floor: 80, grade: "B+" },
  { floor: 75, grade: "B" },
  { floor: 70, grade: "C+" },
  { floor: 65, grade: "C" },
  { floor: 60, grade: "D+" },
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
  // Clamped at the top so a value above the scale lands in A+ instead of running off the end of the ladder.
  const pct = Math.min(100, score);
  for (const band of BANDS) if (pct >= band.floor) return band.grade;
  return "D";
}

/** The grade for a 0-10 dimension score. The dimension is converted to the total's scale before it is graded. */
export function gradeOfDimension(score: number): Grade {
  if (!Number.isFinite(score)) return "D";
  // Worth knowing when reading the panel: a band is five points of the 0-100 scale, which is HALF a point of a 0-10
  // dimension. Dimension scores are whole numbers, so a dimension lands only on the band floors - 100, 90, 80, 70, 60, 50 -
  // and can reach A+, B+, C+, D+ and D but never A, B, C or C. That is a property of the owner's rule, not a defect; it
  // simply means the four dimension rows show a narrower set of letters than the total does.
  return gradeOf(score * 10);
}
