import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { answerQuestion } from '../src/agent/answer-question.ts';
import type { AnswerRun } from '../src/agent/answer-steps.ts';
import { generateQuiz } from '../src/agent/generate-quiz.ts';
import type { QuizRun } from '../src/agent/quiz-steps.ts';
import { seededRandom } from '../src/agent/random.ts';
import { takeNotes } from '../src/agent/trace.ts';
import { createModelChain } from '../src/llm/chain.ts';
import { mastra } from '../src/mastra/index.ts';
import { contextFor } from '../src/mastra/step-data.ts';
import { startFakeModels, type FakeModels } from './helpers/fake-models.ts';
import { readHouse } from './helpers/house-rules.ts';

// What the workflows decide is tested in generate-quiz.test.ts and answer-question.test.ts.
describe('Mastra', () => {
  const house = readHouse('harbor-lofts');
  let fake: FakeModels;
  before(async () => {
    fake = await startFakeModels();
  });
  after(() => fake.close());

  it('knows both workflows and their steps', () => {
    assert.deepEqual(Object.keys(mastra.listWorkflows()), ['writeQuiz', 'answerQuestion']);
    assert.deepEqual(stepsOf('writeQuiz'), ['plan', ['write', 'inspect', 'check'], 'fill', 'freeze']);
    assert.deepEqual(stepsOf('answerQuestion'), ['mask', 'read', 'inspect', 'search']);
  });

  it('never gets the key of a model, and no question with personal data in it, as step data', async () => {
    const chain = createModelChain({ models: fake.models, timeoutMs: 1_000 });
    const shared = { house, chain, deadline: AbortSignal.timeout(5_000) };
    const report = { runId: 'a', modelsAvailable: true, writers: [], checkers: [], independentCheck: null, acceptedFromModel: 0, acceptedAtOnce: 0, filledFromTemplate: 0, rejections: [], stoppedBecause: null, durationMs: 0 };
    const quiz = await (await mastra.getWorkflow('writeQuiz').createRun()).start({
      inputData: { house, questionCount: 6, strategy: 'by_risk' },
      requestContext: contextFor<QuizRun>({ ...shared, mustAsk: new Set(), random: seededRandom(1), report, notes: takeNotes('a'), writer: undefined }),
    });
    const answer = await (await mastra.getWorkflow('answerQuestion').createRun()).start({
      inputData: { question: 'I am ana@example.com. When is check-in?' },
      requestContext: contextFor<AnswerRun>({ ...shared, runId: 'b', notes: takeNotes('b') }),
    });
    assert.equal(quiz.status, 'success');
    const { input: _input, mask: _mask, ...laterSteps } = answer.steps as Record<string, unknown>;
    assert.equal(fake.models[0]?.apiKey, 'test-key');
    assert.doesNotMatch(JSON.stringify(quiz), /test-key/);
    assert.doesNotMatch(JSON.stringify(laterSteps), /test-key|ana@example/);
  });

  it('keeps no finished run, because the question of a guest would stay in it', async () => {
    const chain = createModelChain({ models: [], timeoutMs: 1_000 });
    await generateQuiz({ house, questionCount: 6, strategy: 'by_risk' }, { chain, deadlineMs: 1_000 });
    await answerQuestion({ house, question: 'I am ana@example.com. When is check-in?' }, { chain, deadlineMs: 1_000 });
    const store = await mastra.getStorage()?.getStore('workflows');
    assert.deepEqual((await store?.listWorkflowRuns())?.runs, []);
  });

  it('sends no usage statistics', () => assert.equal(process.env['MASTRA_TELEMETRY_DISABLED'], '1'));
});

type GraphEntry = { type: string; step?: { id: string; serializedStepFlow?: GraphEntry[] } };

function stepsOf(name: 'writeQuiz' | 'answerQuestion'): unknown[] {
  const read = (graph: GraphEntry[]): unknown[] =>
    graph.map(({ step }) => (step?.serializedStepFlow ? read(step.serializedStepFlow) : step?.id));
  return read(mastra.getWorkflow(name).serializedStepGraph as GraphEntry[]);
}
