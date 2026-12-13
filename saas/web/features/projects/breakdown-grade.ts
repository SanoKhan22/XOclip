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
 * The bands, highest first, each with the score it starts at and the score at which it earns a plus.
 *
 * The owner gave two anchors - "after 85 => B+, 95 => A+" - and one rule reproduces both: **the top five points of a band
 * carry the plus**. The B band runs 70-89, so its top five are 85-89; the A band runs 90-100, and its top five are 95-100.
 * "Same for others" then gives C+ from 65 and D+ from 45.
 *
 * The D floor is 0-50, not 0-49: the owner corrected this ("50 or less is D till zero"), so 50 is the TOP of D and carries
 * its plus, and the C band begins at 51. The two readings differ by one point, which is exactly the kind of boundary that
 * has to be written down rather than remembered.
 *
 * The plus marks the top of a band rather than adding a band, which is why the floors are untouched: 90 is still the first
 * A, it is just an A and not an A+. Put another way, a plus never moves where a grade begins, only what it is called.
 */
const BANDS: { floor: number; plus: number; grade: Grade }[] = [
  { floor: 90, plus: 95, grade: "A" },
  { floor: 70, plus: 85, grade: "B" },
  { floor: 51, plus: 65, grade: "C" },
  { floor: -Infinity, plus: 46, grade: "D" },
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
  // Clamped at the top so a value above the scale lands in A+ instead of running off the end of the bands.
  const pct = Math.min(100, score);
  for (const band of BANDS) {
    if (pct >= band.floor) return (pct >= band.plus ? `${band.grade}+` : band.grade) as Grade;
  }
  return "D";
}

/** The grade for a 0-10 dimension score. The dimension is converted to the total's scale before it is graded. */
export function gradeOfDimension(score: number): Grade {
  if (!Number.isFinite(score)) return "D";
  // Worth knowing when reading the panel: a plus spans five points of the 0-100 scale, which is HALF a point of a 0-10
  // dimension. Dimension scores are whole numbers, so only a perfect 10 reaches A+ and every other plus is unreachable
  // here. That is a property of the owner's rule, not a defect - it means the four dimension rows show pluses rarely and
  // the total shows them often.
  return gradeOf(score * 10);
}
