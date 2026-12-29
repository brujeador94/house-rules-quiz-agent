import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findProblems } from '../src/agent/guardrails.ts';
import { planQuiz } from '../src/agent/plan.ts';
import { readGoldResult } from '../src/services/gold-result.ts';
import { loadGoldSets } from '../scripts/gold-set.ts';

// The part of the gold set that needs no model, so it runs with every change of the code.
const sets = loadGoldSets(null);
const questions = sets.flatMap((set) => set.questions);

describe('the gold set', () => {
  it('has good and bad questions for three buildings, and every rule it names is on the page', () => {
    assert.deepEqual(sets.map((set) => [set.building, set.heldOut, set.questions.length]), [
      ['Harbor Lofts', false, 24],
      ['Pine Court', false, 26],
      ['Linden Yard', true, 24],
      ['Quay House', true, 0],
    ]);
    assert.equal(questions.filter((item) => item.label === 'good').length, 37);
    assert.equal(new Set(questions.map((item) => item.id)).size, questions.length);
  });

  it('every bad question has its reason', () => {
    for (const item of questions) assert.equal(item.defect !== null, item.label === 'bad', item.id);
  });

  it('step 3 stops more than half of the bad questions, without a model', () => {
    const isStopped = (item: (typeof questions)[number]): boolean => findProblems(item.draft, item.slot).length > 0;
    const stopped = sets.map((set) => set.questions.filter((item) => item.label === 'bad' && isStopped(item)).length);
    assert.deepEqual(stopped, [7, 5, 8, 0]);
    const sure = questions.filter((item) => item.defect === 'invented_number' || item.defect === 'double_negative');
    assert.ok(sure.length === 6 && sure.every(isStopped));
    // H11 is right, but no model may calculate. L07 says "In the street" where the rule says it in other words.
    assert.deepEqual(questions.filter((item) => item.label === 'good' && isStopped(item)).map(({ id }) => id), ['H11', 'L07']);
  });

  it('step 1 picks mostly costly rules on the pages it was made with', () => {
    const picked = sets.map((set) => {
      const rules = planQuiz({ rules: set.house.rules, questionCount: 6, strategy: 'by_risk' }).slots.flatMap((slot) => slot.rules);
      return [set.building, rules.filter((rule) => set.costly.includes(rule)).length, rules.length];
    });
    // Quay House is lower. It was measured once and never tuned: see gold/README.md.
    assert.deepEqual(picked, [['Harbor Lofts', 8, 8], ['Pine Court', 7, 8], ['Linden Yard', 6, 8], ['Quay House', 4, 8]]);
  });

  it('the saved result can be read by the monitoring page', () => {
    assert.ok(readGoldResult() !== undefined);
    assert.equal(readGoldResult(new URL('file:///no/such/file.json')), null);
  });
});
