import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { findProblems } from '../src/agent/guardrails.ts';
import { planQuiz } from '../src/agent/plan.ts';
import { seededRandom } from '../src/agent/random.ts';
import { writeFromTemplate } from '../src/agent/template-writer.ts';
import { STRATEGIES } from '../src/domain/quiz.ts';
import { parseRules } from '../src/rules/parse-rules.ts';
import { BUILDINGS, readHouse } from './helpers/house-rules.ts';

const PAGES = [
  ...BUILDINGS.map((building) => [building, () => readHouse(building)] as const),
  // 24-hour times, "9am", euros, decimals and thousands
  ['another page', () => parseRules(readFileSync(new URL('./helpers/other-page.md', import.meta.url), 'utf8'))] as const,
];

describe('questions written without a model', () => {
  for (const [building, readRules] of PAGES) {
    it(`${building}: 600 questions, all pass the checks, no wrong answer is on the page`, () => {
      // The agent refuses questions with a link. That has its own test.
      const rules = readRules().rules.filter((rule) => !rule.text.includes('https:'));
      const pageText = rules.map((rule) => rule.text).join('\n');
      let written = 0;
      for (let seed = 0; written < 600; seed += 1) {
        const strategy = STRATEGIES[seed % STRATEGIES.length] ?? 'by_risk';
        const { slots } = planQuiz({ rules, questionCount: 5 + (seed % 4), strategy });
        for (const slot of slots) {
          const draft = writeFromTemplate(slot, rules, seededRandom(seed * 100 + slot.slot));
          if (!draft) continue;
          assert.deepEqual(findProblems(draft, slot), []);
          const blank = /^Fill in the blank: "(.*)"$/.exec(draft.prompt)?.[1];
          const complete = (answer: string) => (blank ? blank.replace('____', answer) : answer);
          for (const answer of draft.correct) assert.ok(pageText.includes(complete(answer)), complete(answer));
          for (const answer of draft.wrong) assert.ok(!pageText.includes(complete(answer)), complete(answer));
          written += 1;
        }
      }
    });
  }

  it('gives no hint through the topics of the statements', () => {
    for (const building of BUILDINGS) {
      const { rules } = readHouse(building);
      // A false statement is a rule with one value changed, so most of its words still lead to its topic.
      const topicOf = (statement: string) =>
        rules.find((rule) => rule.text === statement)?.section ??
        rules.toSorted((a, b) => sameWords(b.text, statement) - sameWords(a.text, statement))[0]?.section;
      for (let seed = 0; seed < 40; seed += 1) {
        for (const slot of planQuiz({ rules, questionCount: 8, strategy: STRATEGIES[seed % 3] ?? 'by_risk' }).slots) {
          const draft = writeFromTemplate(slot, rules, seededRandom(seed));
          if (!draft?.prompt.startsWith('Which')) continue;
          const topics = new Set(draft.wrong.map(topicOf)).size;
          assert.equal(topics, slot.kind === 'multiple' ? 1 : 3, JSON.stringify(draft));
        }
      }
    }
  });

  it('can ask about most rules of both pages', () => {
    for (const building of BUILDINGS) {
      const { rules } = readHouse(building);
      const possible = rules.filter((rule) => writeFromTemplate({ slot: 1, kind: 'single', rules: [rule] }, rules, seededRandom(1)));
      assert.ok(possible.length >= rules.length - 3, `${building}: ${possible.length} of ${rules.length}`);
    }
  });
});

/** Share of the words of a rule that a statement has too, from 0 to 1. */
function sameWords(rule: string, statement: string): number {
  const words = new Set(statement.split(' '));
  const all = rule.split(' ');
  return all.filter((word) => words.has(word)).length / all.length;
}
