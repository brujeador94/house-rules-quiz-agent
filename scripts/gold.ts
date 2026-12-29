import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { answerQuestion } from '../src/agent/answer-question.ts';
import { checkBlind, toOptions } from '../src/agent/check.ts';
import { findProblems, type Finding } from '../src/agent/guardrails.ts';
import { planQuiz } from '../src/agent/plan.ts';
import { PROMPT_VERSION } from '../src/agent/prompts.ts';
import { seededRandom, shuffle } from '../src/agent/random.ts';
import { loadConfig } from '../src/config.ts';
import { AllModelsFailedError, createModelChain } from '../src/llm/chain.ts';
import { GOLD_RESULT, type GoldResult } from '../src/services/gold-result.ts';
import { loadGoldSets, readLabels, type GoldQuestion, type GoldSet } from './gold-set.ts';

/**
 * Sends questions with a known verdict through the checks of the agent and counts what they get
 * right. It runs the same code as the app. Without a model key only the checks in code run.
 *
 *   npm run gold                  prints the result. About 12 minutes on the free plan of Groq
 *   npm run gold -- --dev         only the two sample pages. For trying out a prompt, so that the
 *                                 held-out pages stay unseen until the last run
 *   npm run gold -- --save        also writes gold/last-run.json, which the monitoring page shows
 *   npm run gold -- --pause 0     no wait between calls, for a paid plan or a local model
 *   npm run gold -- --patient     lets one call take 30 minutes, for a slow local model
 */
const { values } = parseArgs({
  options: {
    dev: { type: 'boolean', default: false },
    save: { type: 'boolean', default: false },
    pause: { type: 'string', default: '20' },
    patient: { type: 'boolean', default: false },
  },
});
if (values.dev && values.save) throw new Error('A run with --dev is only a part of the result, so it cannot be saved.');
const config = loadConfig({ STAFF_API_KEY: 'not-used-by-the-gold-set', ...process.env });
const timeoutMs = values.patient ? 30 * 60_000 : config.modelTimeoutMs;
const chain = createModelChain({ models: config.models, timeoutMs });
const hasModels = chain.models.length > 0;
const QUESTIONS_PER_CALL = 6;

let calls = 0;
/** One model call at a time, with a pause that keeps us inside the limits of a free plan. */
async function ask<T>(what: string, work: () => Promise<T>): Promise<T> {
  if (calls > 0) await sleep(Number(values.pause) * 1000);
  calls += 1;
  process.stderr.write(`\r${what}, call ${calls}          `);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof AllModelsFailedError) || attempt === 3) throw error;
      process.stderr.write(`\n${error.message}. Next try in a minute.\n`);
      await sleep(60_000);
    }
  }
}

const labels = readLabels();
const sets = loadGoldSets(labels).filter((set) => !values.dev || !set.heldOut);
const allLabelled = labels !== null && sets.every((set) => set.questions.every(({ id }) => id in labels.labels));
const verdicts = new Map<string, Finding | 'confirmed'>();
const wrongAnswers: string[] = [];
let checker: string | null = null;
const result: GoldResult['sets'] = [];

for (const set of sets) {
  const plan = planQuiz({ rules: set.house.rules, questionCount: config.questionsPerQuiz, strategy: 'by_risk' });
  const picked = plan.slots.flatMap((slot) => slot.rules);

  // Step 3, the checks in code.
  const left: GoldQuestion[] = [];
  for (const item of set.questions) {
    const [finding] = findProblems(item.draft, item.slot);
    if (finding) verdicts.set(item.id, finding);
    else left.push(item);
  }
  const stoppedByCode = set.questions.filter((item) => item.label === 'bad' && verdicts.has(item.id)).length;

  // Step 4, the check by a model that does not see the answers. Good and bad ones mixed, like in a quiz.
  if (hasModels) await checkWithModel(set, left);
  const answeredRight = hasModels ? await askAboutRules(set) : 0;

  const isStopped = ({ id }: GoldQuestion): boolean => (verdicts.get(id) ?? 'confirmed') !== 'confirmed';
  const good = set.questions.filter((item) => item.label === 'good');
  const bad = set.questions.filter((item) => item.label === 'bad');
  if (hasModels) {
    const [stopped, refused] = [bad.filter(isStopped).length, good.filter(isStopped).length];
    process.stderr.write(
      `\r${set.building}: ${stopped} of ${bad.length} bad stopped, ${refused} of ${good.length} good refused, ${answeredRight} of ${set.asks.length} asks right\n`,
    );
  }
  result.push({
    building: set.building,
    heldOut: set.heldOut,
    picked: picked.length,
    pickedCostly: picked.filter((rule) => set.costly.includes(rule)).length,
    bad: bad.length,
    stopped: bad.filter(isStopped).length,
    stoppedByCode,
    good: good.length,
    refused: good.filter(isStopped).length,
    asked: hasModels ? set.asks.length : 0,
    answeredRight,
  });
}

async function checkWithModel(set: GoldSet, questions: GoldQuestion[]): Promise<void> {
  const random = seededRandom(11);
  const mixed = shuffle(questions, random);
  for (let start = 0; start < mixed.length; start += QUESTIONS_PER_CALL) {
    const batch = mixed.slice(start, start + QUESTIONS_PER_CALL).map((item, index) => ({ item, slot: { ...item.slot, slot: index + 1 } }));
    const toCheck = batch.map(({ item, slot }) => ({ slot, draft: item.draft, options: toOptions(item.draft, random) }));
    const check = await ask(`Checking ${set.building}`, () =>
      checkBlind({ house: set.house, questions: toCheck, writer: chain.models[0], runId: 'gold' }, chain, AbortSignal.timeout(timeoutMs)),
    );
    checker = `${check.model.provider}:${check.model.model}`;
    for (const { item, slot } of batch) {
      verdicts.set(item.id, check.verdicts.get(slot.slot) ?? { reason: 'no_reply', message: 'The checker did not answer this question.' });
    }
  }
}

async function askAboutRules(set: GoldSet): Promise<number> {
  let right = 0;
  for (const item of set.asks) {
    const answer = await ask(`Asking ${set.building}`, () => answerQuestion({ house: set.house, question: item.question }, { chain, deadlineMs: timeoutMs }));
    const named = answer.rules.some((rule) => item.expect.includes(rule));
    const isRight = item.expect.length === 0 ? answer.outcome === 'not_on_the_page' : answer.outcome === 'answered' && named;
    if (isRight) right += 1;
    else wrongAnswers.push(`${item.id} "${item.question}" ${answer.outcome}: ${answer.text} [${answer.rules.map((rule) => rule.text).join(' | ')}]`);
  }
  return right;
}

process.stderr.write('\r');
console.log(`\nPrompts ${PROMPT_VERSION}. ${checker ? `Checked by ${checker}.` : 'No model key, so only the checks in code ran.'}`);
console.log(allLabelled ? `Labels by ${labels.reviewer}.` : 'The labels are a draft. Run "npm run gold:label" to judge the questions yourself.');
console.table(
  result.map((set) => ({
    building: `${set.building}${set.heldOut ? ' (held out)' : ''}`,
    'bad stopped': `${set.stopped} of ${set.bad}`,
    'by code alone': set.stoppedByCode,
    'good refused': `${set.refused} of ${set.good}`,
    'asks right': `${set.answeredRight} of ${set.asked}`,
    'costly rules chosen': `${set.pickedCostly} of ${set.picked}`,
  })),
);

const all = sets.flatMap((set) => set.questions);
const verdictOf = (item: GoldQuestion): Finding | 'confirmed' => verdicts.get(item.id) ?? 'confirmed';
const byDefect = Object.groupBy(all.filter((item) => item.label === 'bad'), (item) => item.defect ?? 'labelled bad');
console.log('Bad questions stopped, by what is wrong with them:');
for (const [defect, list = []] of Object.entries(byDefect)) {
  console.log(`  ${defect.padEnd(20)} ${list.filter((item) => verdictOf(item) !== 'confirmed').length} of ${list.length}`);
}
const list = (title: string, items: string[]): void => {
  if (items.length > 0) console.log(`\n${title}\n${items.map((item) => `  ${item}`).join('\n')}`);
};
list('Bad, but it got through:', all.filter((item) => item.label === 'bad' && verdictOf(item) === 'confirmed').map((item) => `${item.id} ${item.draft.prompt} (${item.why})`));
list(
  'Good, but refused:',
  all.flatMap((item) => {
    const verdict = verdictOf(item);
    return item.label === 'good' && verdict !== 'confirmed' ? [`${item.id} ${item.draft.prompt} (${verdict.message})`] : [];
  }),
);
list('Guest questions with a wrong answer:', wrongAnswers);
if (labels) list('Where you and the draft disagree:', all.filter((item) => item.label !== item.draftLabel).map((item) => `${item.id} you: ${item.label}, draft: ${item.draftLabel}`));

if (values.save) {
  const saved: GoldResult = {
    ranAt: new Date().toISOString(),
    promptVersion: PROMPT_VERSION,
    checker,
    reviewedBy: allLabelled ? labels.reviewer : null,
    sets: result,
  };
  writeFileSync(GOLD_RESULT, `${JSON.stringify(saved, null, 2)}\n`);
  console.log('\nSaved to gold/last-run.json');
}
