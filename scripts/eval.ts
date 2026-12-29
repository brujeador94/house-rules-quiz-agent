import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { generateQuiz } from '../src/agent/generate-quiz.ts';
import { PROMPT_VERSION } from '../src/agent/prompts.ts';
import { loadConfig } from '../src/config.ts';
import { createModelChain, type CallRecord } from '../src/llm/chain.ts';
import { parseRules } from '../src/rules/parse-rules.ts';

/**
 * Runs the agent with the real models on both rules pages and measures the result. Run it before you
 * change a prompt and after, and compare.
 *
 *   npm run eval                       four quizzes: both buildings, by risk and by section. About 4 minutes
 *   npm run eval -- --one              only one quiz, in a few seconds
 *   npm run eval -- --show             also prints the questions, to judge the wording yourself
 *   npm run eval -- --pause 0          no wait between quizzes, for a paid plan
 */
const { values } = parseArgs({
  options: { show: { type: 'boolean', default: false }, one: { type: 'boolean', default: false }, pause: { type: 'string', default: '60' } },
});
const config = loadConfig({ STAFF_API_KEY: 'not-used-by-the-evaluation', ...process.env });
if (config.models.length === 0) {
  console.error('Put GROQ_API_KEY and COHERE_API_KEY in .env first.');
  process.exit(1);
}

const calls: CallRecord[] = [];
const chain = createModelChain({ models: config.models, timeoutMs: config.modelTimeoutMs, onCall: (call) => calls.push(call) });
const results: Array<Record<string, string | number>> = [];
const reasons = new Map<string, number>();
let asked = 0;
let rightAtOnce = 0;
let fromModel = 0;

for (const building of values.one ? ['harbor-lofts'] : ['harbor-lofts', 'pine-court']) {
  const house = parseRules(readFileSync(new URL(`../house-rules/house-rules-${building}.md`, import.meta.url), 'utf8'));
  // Without guests there are no past mistakes to choose from, so that strategy is left out.
  for (const strategy of values.one ? (['by_risk'] as const) : (['by_risk', 'by_section'] as const)) {
    // The free plan of Groq allows 8,000 tokens per minute and model. One quiz needs about half.
    if (results.length > 0) await sleep(Number(values.pause) * 1000);
    const { questions, origin, report } = await generateQuiz(
      { house, strategy, questionCount: config.questionsPerQuiz },
      { chain, deadlineMs: config.generationDeadlineMs },
    );
    const firstRound = new Set(report.rejections.filter(({ round }) => round === 1).map(({ slot }) => slot));
    asked += questions.length;
    fromModel += report.acceptedFromModel;
    rightAtOnce += origin === 'template' ? 0 : questions.length - firstRound.size;
    for (const problem of report.rejections.flatMap(({ problems }) => problems)) {
      const reason = problem.replace(/".*"/g, '"..."').replace(/: .*/, '');
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    results.push({
      building,
      strategy,
      'from the model': report.acceptedFromModel,
      'from templates': report.filledFromTemplate,
      rejected: report.rejections.length,
      seconds: Number((report.durationMs / 1000).toFixed(1)),
      writer: [...new Set(report.writers)].join(' ') || '-',
      checker: [...new Set(report.checkers)].join(' ') || '-',
    });
    if (report.stoppedBecause) console.log(`${building}, ${strategy}: ${report.stoppedBecause}`);
    if (values.show) {
      for (const question of questions) {
        console.log(`\n${question.position}. ${question.prompt}   [${question.origin}, ${question.section}]`);
        for (const option of question.options) console.log(`   ${question.correctOptionIds.includes(option.id) ? '*' : ' '} ${option.text}`);
      }
      console.log('');
    }
  }
}

const share = (part: number): string => `${Math.round((part / asked) * 100)}% (${part} of ${asked})`;
console.log(`\nPrompt version ${PROMPT_VERSION}\n`);
console.table(results);
console.log(`Accepted at the first try:   ${share(rightAtOnce)}`);
console.log(`Written by a model in total: ${share(fromModel)}`);
if (reasons.size > 0) {
  console.log('\nWhy questions were rejected:');
  for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1])) console.log(`  ${count} x ${reason}`);
}
console.log('\nModel calls:');
console.table(
  Object.entries(Object.groupBy(calls, (call) => `${call.provider}:${call.model}`)).map(([model, list = []]) => ({
    model,
    calls: list.length,
    failed: list.filter((call) => call.outcome !== 'ok').map((call) => call.outcome).join(', ') || 0,
    'average seconds': Number((list.reduce((sum, call) => sum + call.latencyMs, 0) / list.length / 1000).toFixed(1)),
    'tokens in': list.reduce((sum, call) => sum + (call.inputTokens ?? 0), 0),
    'tokens out': list.reduce((sum, call) => sum + (call.outputTokens ?? 0), 0),
  })),
);
const failures = Object.groupBy(calls.filter((call) => call.error), (call) => `${call.provider}:${call.model}: ${call.error}`);
if (Object.keys(failures).length > 0) {
  console.log('\nWhy calls failed:');
  for (const [reason, list = []] of Object.entries(failures)) console.log(`  ${list.length} x ${reason}`);
}
