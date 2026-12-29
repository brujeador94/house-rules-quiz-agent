/**
 * Scoring. Pure functions, no I/O and no model: the same answers always give the same score.
 */

export const POINTS_PER_QUESTION = 4;

// 10% growth written as 11/10, so the third weight is stored as 1.21 and not 1.2100000000000002.
const GROWTH_NUMERATOR = 11;
const GROWTH_DENOMINATOR = 10;

/** Weight of a question. Positions start at 1: 1, 1.1, 1.21, 1.331, ... */
export function weightAt(position: number): number {
  if (!Number.isInteger(position) || position < 1) {
    throw new RangeError(`Position must be a whole number from 1, got ${position}`);
  }
  let numerator = 1;
  let denominator = 1;
  for (let step = 1; step < position; step += 1) {
    numerator *= GROWTH_NUMERATOR;
    denominator *= GROWTH_DENOMINATOR;
  }
  return numerator / denominator;
}

/**
 * Points for one answer: 4 x (correct options picked / correct options that exist).
 * With one correct option this is 4 or 0. With two it is 4, 2 or 0.
 *
 * The formula alone would give 4 points to a guest who ticks every box, so an answer may not
 * hold more picks than there are correct options. The guest sees that number ("Choose 2"), and
 * every wrong pick uses up the place of a right one.
 */
export function scoreAnswer(correctIds: readonly string[], pickedIds: readonly string[]): number {
  const correct = new Set(correctIds);
  const picked = new Set(pickedIds);
  if (correct.size === 0) {
    throw new RangeError('A question needs at least one correct option');
  }
  if (picked.size > correct.size) {
    throw new RangeError(`Too many options picked: ${picked.size} of ${correct.size} allowed`);
  }
  let hits = 0;
  for (const id of picked) {
    if (correct.has(id)) hits += 1;
  }
  return (POINTS_PER_QUESTION * hits) / correct.size;
}

export interface WeightedScore {
  score: number;
  weight: number;
}

/**
 * Weighted average of the question scores, from 0 to 4, rounded to 2 decimals.
 * The rounded value is the one we show, store and compare with the pass mark, so a guest never
 * sees "3.00, not passed".
 */
export function finalScore(answers: readonly WeightedScore[]): number {
  if (answers.length === 0) {
    throw new RangeError('Cannot score an attempt without answers');
  }
  let weightedPoints = 0;
  let totalWeight = 0;
  for (const { score, weight } of answers) {
    weightedPoints += score * weight;
    totalWeight += weight;
  }
  return Math.round((weightedPoints / totalWeight) * 100) / 100;
}
