import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupRisk, NotEnoughRulesError, planQuiz } from '../src/agent/plan.ts';
import { STRATEGIES } from '../src/domain/quiz.ts';
import { parseRules } from '../src/rules/parse-rules.ts';
import { BUILDINGS, readHouse } from './helpers/house-rules.ts';

describe('planning a quiz', () => {
  for (const building of BUILDINGS) {
    for (const strategy of STRATEGIES) {
      for (const questionCount of [5, 6, 7, 8]) {
        it(`${building}, ${strategy}, ${questionCount} questions`, () => {
          const { slots } = planQuiz({ rules: readHouse(building).rules, questionCount, strategy });
          assert.equal(slots.length, questionCount);
          assert.ok(slots.some((slot) => slot.kind === 'multiple'));
          for (const slot of slots) {
            assert.equal(slot.rules.length, slot.kind === 'multiple' ? 2 : 1);
            assert.equal(new Set(slot.rules.map((rule) => rule.section)).size, 1);
          }
          const keys = slots.flatMap((slot) => slot.rules.map((rule) => rule.key));
          assert.equal(new Set(keys).size, keys.length, 'a rule is asked once');
          const risks = slots.map((slot) => groupRisk(slot.rules));
          assert.deepEqual(risks, risks.toSorted((a, b) => a - b), 'the costliest mistake comes last');
        });
      }
    }
  }

  it('by_risk covers the topics of the front desk in both buildings', () => {
    const sections = (building: string) =>
      new Set(planQuiz({ rules: readHouse(building).rules, questionCount: 6, strategy: 'by_risk' }).slots.map((s) => s.rules[0]?.section));
    for (const section of ['Check-in and check-out', 'Noise', 'Parking', 'Deposits and damages']) {
      assert.ok(sections('harbor-lofts').has(section), section);
    }
    for (const section of ['Quiet', 'Cars', 'Money']) assert.ok(sections('pine-court').has(section), section);
  });

  it('by_section never doubles a section while others are free', () => {
    const { slots } = planQuiz({ rules: readHouse('pine-court').rules, questionCount: 8, strategy: 'by_section' });
    const singles = slots.filter((slot) => slot.kind === 'single').map((slot) => slot.rules[0]?.section);
    assert.equal(new Set(singles).size, singles.length);
  });

  it('by_past_mistakes puts what guests missed most in the quiz', () => {
    const { rules } = readHouse('harbor-lofts');
    const gym = rules.find((rule) => rule.text.startsWith('The gym'));
    assert.ok(gym);
    const planned = (missRates: Map<string, number>) =>
      planQuiz({ rules, questionCount: 5, strategy: 'by_past_mistakes', missRates }).slots.flatMap((slot) => slot.rules);
    assert.ok(!planned(new Map()).includes(gym));
    assert.ok(planned(new Map([[gym.key, 0.9]])).includes(gym));
  });

  it('never plans a rule the guest already knows, and starts with the missed ones', () => {
    const { rules } = readHouse('harbor-lofts');
    const known = new Set(rules.slice(0, 20).map((rule) => rule.key));
    const missed = rules.slice(25, 27);
    const { slots, spare } = planQuiz({
      rules,
      questionCount: 6,
      strategy: 'by_risk',
      exclude: known,
      askFirst: new Set(missed.map((rule) => rule.key)),
    });
    const planned = slots.flatMap((slot) => slot.rules);
    assert.ok(![...planned, ...spare].some((rule) => known.has(rule.key)));
    for (const rule of missed) assert.ok(planned.includes(rule));
  });

  it('says so when a page is too short for a quiz', () => {
    const { rules } = parseRules('# Tiny\n## Rules\n- No pets.\n- No parties.\n');
    assert.throws(() => planQuiz({ rules, questionCount: 6, strategy: 'by_risk' }), NotEnoughRulesError);
  });
});
