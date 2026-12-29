import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { finalScore, scoreAnswer, weightAt } from '../src/domain/scoring.ts';

describe('weights', () => {
  it('start at 1 and grow 10% per question, as exact decimals', () => {
    const weights = [1, 2, 3, 4, 5, 6, 7, 8].map(weightAt);
    assert.deepEqual(weights, [1, 1.1, 1.21, 1.331, 1.4641, 1.61051, 1.771561, 1.9487171]);
  });

  it('refuse a position that does not exist', () => {
    for (const position of [0, -1, 1.5, Number.NaN]) assert.throws(() => weightAt(position), RangeError);
  });
});

describe('score of one answer', () => {
  const cases: Array<[name: string, correct: string[], picked: string[], points: number]> = [
    ['one correct option, picked', ['b'], ['b'], 4],
    ['one correct option, missed', ['b'], ['a'], 0],
    ['two correct, both picked', ['a', 'c'], ['c', 'a'], 4],
    ['two correct, one picked', ['a', 'c'], ['a'], 2],
    ['two correct, one right and one wrong pick', ['a', 'c'], ['a', 'b'], 2],
    ['two correct, two wrong picks', ['a', 'c'], ['b', 'd'], 0],
    ['nothing picked', ['a', 'c'], [], 0],
    ['the same option twice counts once', ['a', 'c'], ['a', 'a'], 2],
    ['three correct, one picked', ['a', 'b', 'c'], ['a'], 4 / 3],
  ];
  for (const [name, correct, picked, points] of cases) {
    it(name, () => assert.equal(scoreAnswer(correct, picked), points));
  }

  it('refuses more picks than there are correct options, so ticking every box pays nothing', () => {
    assert.throws(() => scoreAnswer(['a', 'c'], ['a', 'b', 'c', 'd']), RangeError);
    assert.throws(() => scoreAnswer(['a'], ['a', 'b']), RangeError);
  });
});

describe('final score', () => {
  const scored = (scores: number[]) => scores.map((score, index) => ({ score, weight: weightAt(index + 1) }));

  it('is a weighted average, checked by hand', () => {
    // (4x1 + 0x1.1 + 2x1.21 + 4x1.331 + 0x1.4641) / 6.1051 = 11.744 / 6.1051 = 1.9236...
    assert.equal(finalScore(scored([4, 0, 2, 4, 0])), 1.92);
  });

  it('is 4 when all is right and 0 when all is wrong, for every quiz length', () => {
    for (const length of [5, 6, 7, 8]) {
      assert.equal(finalScore(scored(Array(length).fill(4))), 4);
      assert.equal(finalScore(scored(Array(length).fill(0))), 0);
    }
  });

  it('counts a late mistake more than an early one', () => {
    assert.ok(finalScore(scored([0, 4, 4, 4, 4])) > finalScore(scored([4, 4, 4, 4, 0])));
  });

  it('refuses an attempt without answers', () => {
    assert.throws(() => finalScore([]), RangeError);
  });

  it('equals exact whole-number arithmetic for every possible result of 5 to 8 questions', () => {
    let checked = 0;
    for (const length of [5, 6, 7, 8]) {
      for (const scores of combinations(length)) {
        assert.equal(finalScore(scored(scores)), exactFinalScore(scores), `scores ${scores.join(', ')}`);
        checked += 1;
      }
    }
    assert.equal(checked, 3 ** 5 + 3 ** 6 + 3 ** 7 + 3 ** 8);
  });
});

/** Every list of the scores 0, 2 and 4 with the given length. */
function* combinations(length: number): Generator<number[]> {
  for (let code = 0; code < 3 ** length; code += 1) {
    yield Array.from({ length }, (_, index) => (Math.floor(code / 3 ** index) % 3) * 2);
  }
}

/** The same average with big integers: weights 11^i x 10^(n-1-i), rounded half up to 2 decimals. */
function exactFinalScore(scores: number[]): number {
  let points = 0n;
  let total = 0n;
  scores.forEach((score, index) => {
    const weight = 11n ** BigInt(index) * 10n ** BigInt(scores.length - 1 - index);
    points += BigInt(score) * weight;
    total += weight;
  });
  return Number((points * 200n + total) / (total * 2n)) / 100;
}
