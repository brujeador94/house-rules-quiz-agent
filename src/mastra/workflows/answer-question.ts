import { createStep, createWorkflow } from '@mastra/core/workflows';
import { inspectReply, maskPersonalData, readRules, searchRules, type Answer, type AnswerRun } from '../../agent/answer-steps.ts';
import type { AnswerReply } from '../../agent/prompts.ts';
import { AllModelsFailedError } from '../../llm/chain.ts';
import { data, KEEP_NO_RUNS, runOf } from '../step-data.ts';

/**
 * Answers a question about the house rules. A second fixed workflow, with one model step:
 *
 *   1. mask     code    emails, phone numbers and other long numbers never reach a model
 *   2. read     model   gets the rules and the question, returns an answer and the rules it used
 *   3. inspect  code    the rules must exist, and every number must come from them
 *   4. search   code    only if step 2 or 3 failed: the closest rules, without a written answer
 *
 * The exact text of the rules is always shown next to the answer, so the reader can check it. When
 * the page does not say it, the answer says so, points to the front desk and never guesses. The reader
 * then gets every topic the page does cover, straight from the rules and without a model.
 */

const mask = createStep({
  id: 'mask',
  description: 'Code: hides emails, phone numbers and other long numbers',
  inputSchema: data<{ question: string }>(),
  outputSchema: data<{ question: string }>(),
  execute: async ({ inputData, requestContext }) => {
    const question = await runOf<AnswerRun>(requestContext).notes.step(
      '1 mask',
      // The original text stays out of the trace.
      { characters: inputData.question.length },
      () => maskPersonalData(inputData.question),
      (masked) => ({ output: masked }),
    );
    return { question };
  },
});

const read = createStep({
  id: 'read',
  description: 'Model: answers from the rules and names the rules it used',
  inputSchema: data<{ question: string }>(),
  outputSchema: data<{ question: string; reply: AnswerReply | null }>(),
  execute: async ({ inputData: { question }, requestContext }) => {
    const run = runOf<AnswerRun>(requestContext);
    try {
      const reply = await run.notes.step('2 read', question, (onCall) => readRules(run, question, onCall), (output) => ({ output }));
      return { question, reply };
    } catch (error) {
      if (!(error instanceof AllModelsFailedError)) throw error;
      return { question, reply: null };
    }
  },
});

const inspect = createStep({
  id: 'inspect',
  description: 'Code: the rules must exist, and every number must come from them',
  inputSchema: data<{ question: string; reply: AnswerReply | null }>(),
  outputSchema: data<{ question: string }>(),
  execute: async ({ inputData: { question, reply }, requestContext, bail }) => {
    if (reply === null) return { question };
    const { house, notes } = runOf<AnswerRun>(requestContext);
    const { answer } = await notes.step(
      '3 inspect',
      reply,
      () => inspectReply(house, question, reply),
      ({ problem }) => ({ output: problem ?? 'fine', warning: problem }),
    );
    // There is something safe to show, so the workflow ends here.
    return answer ? bail(answer) : { question };
  },
});

const search = createStep({
  id: 'search',
  description: 'Code: finds the closest rules without a model',
  inputSchema: data<{ question: string }>(),
  outputSchema: data<Answer>(),
  execute: async ({ inputData: { question }, requestContext }) => {
    const { house, notes } = runOf<AnswerRun>(requestContext);
    return notes.step(
      '4 search',
      question,
      () => searchRules(house, question),
      ({ rules }) => ({ output: rules.map((rule) => rule.text), warning: 'no written answer, only the closest rules' }),
    );
  },
});

export const answerQuestion = createWorkflow({
  id: 'answer-question',
  inputSchema: data<{ question: string }>(),
  outputSchema: data<Answer>(),
  options: KEEP_NO_RUNS,
})
  .then(mask)
  .then(read)
  .then(inspect)
  .then(search)
  .commit();
