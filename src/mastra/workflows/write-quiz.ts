import { createStep, createWorkflow, type Step } from '@mastra/core/workflows';
import { NotEnoughRulesError, planQuiz } from '../../agent/plan.ts';
import type { QuestionToCheck } from '../../agent/prompts.ts';
import {
  checkQuestions,
  describeRejections,
  fillFromTemplates,
  freeze,
  inspectDrafts,
  toLine,
  writeQuestions,
  type Drafts,
  type Progress,
  type QuizRequest,
  type QuizRun,
  type Rejection,
  type WrittenQuestion,
} from '../../agent/quiz-steps.ts';
import { MIN_QUESTIONS, type Question } from '../../domain/quiz.ts';
import { AllModelsFailedError } from '../../llm/chain.ts';
import { data, KEEP_NO_RUNS, runOf } from '../step-data.ts';

/**
 * The agent. A fixed workflow with two model steps, and code around both of them:
 *
 *   1. plan      code           which rules to ask about
 *   2. write     model          the wording of one question per slot
 *   3. inspect   code           answers that are not in the rule, invented numbers, links, form
 *   4. check     another model  takes the quiz without the answer key and must agree with it
 *      Rejected questions go back to step 2 once, with the reasons.
 *   5. fill      code           template questions for every slot that is still empty
 *   6. freeze    code           order, weights and answer key
 *
 * A question written by a model reaches a guest only after steps 3 and 4. If the models are down,
 * slow or wrong, step 5 fills the quiz.
 */

const MAX_ROUNDS = 2;

type LoopBody = Step<'write-and-check', unknown, Progress, Progress>;

const plan = createStep({
  id: 'plan',
  description: 'Code: picks the rules to ask about',
  inputSchema: data<QuizRequest>(),
  outputSchema: data<Progress>(),
  execute: async ({ inputData, requestContext }) => {
    const { house, notes } = runOf<QuizRun>(requestContext);
    const { slots, spare } = await notes.step(
      '1 plan',
      { strategy: inputData.strategy, questions: inputData.questionCount, rulesOnThePage: house.rules.length },
      () => planQuiz({ ...inputData, rules: house.rules }),
      (planned) => ({ output: planned.slots.map(toLine) }),
    );
    return { round: 0, slots, spare, open: slots, accepted: [], corrections: [], stopped: false };
  },
});

const write = createStep({
  id: 'write',
  description: 'Model: words one question per slot',
  inputSchema: data<Progress>(),
  outputSchema: data<Progress & { drafts: Drafts }>(),
  execute: async ({ inputData, requestContext, bail }) => {
    const run = runOf<QuizRun>(requestContext);
    const progress = { ...inputData, round: inputData.round + 1 };
    if (run.chain.models.length === 0) return bail(stop(run, progress, 'no model key is set'));
    try {
      const drafts = await run.notes.step(
        `2 write${tryNumber(progress)}`,
        { slots: progress.open.map(toLine), rejected: progress.corrections },
        (onCall) => writeQuestions(run, progress, onCall),
        (written) => ({ output: written.map(({ slot, draft }) => ({ slot, ...draft })) }),
      );
      return { ...progress, drafts };
    } catch (error) {
      return bail(stop(run, progress, noAnswer(error)));
    }
  },
});

const inspect = createStep({
  id: 'inspect',
  description: 'Code: refuses answers that are not in the rule, invented numbers, links and broken form',
  inputSchema: data<Progress & { drafts: Drafts }>(),
  outputSchema: data<Progress & { candidates: QuestionToCheck[]; rejected: Rejection[] }>(),
  execute: async ({ inputData: { drafts, ...progress }, requestContext }) => {
    const { notes, random } = runOf<QuizRun>(requestContext);
    const inspected = await notes.step(
      `3 inspect${tryNumber(progress)}`,
      drafts.map(({ draft }) => draft.prompt),
      () => inspectDrafts(progress, drafts, random),
      describeRejections,
    );
    return { ...progress, ...inspected };
  },
});

const check = createStep({
  id: 'check',
  description: 'Another model: takes the quiz without the answer key',
  inputSchema: data<Progress & { candidates: QuestionToCheck[]; rejected: Rejection[] }>(),
  outputSchema: data<Progress>(),
  execute: async ({ inputData: { candidates, rejected, ...progress }, requestContext, bail }) => {
    const run = runOf<QuizRun>(requestContext);
    if (candidates.length === 0) return closeRound(run, progress, [], rejected);
    try {
      const checked = await run.notes.step(
        `4 check${tryNumber(progress)}`,
        candidates.map(({ slot, draft, options }) => ({ slot: slot.slot, question: draft.prompt, options })),
        (onCall) => checkQuestions(run, candidates, progress.round, onCall),
        describeRejections,
      );
      return closeRound(run, progress, checked.confirmed, [...rejected, ...checked.rejected]);
    } catch (error) {
      return bail(stop(run, progress, noAnswer(error)));
    }
  },
});

const fill = createStep({
  id: 'fill',
  description: 'Code: a template question for every slot that is still empty',
  inputSchema: data<Progress>(),
  outputSchema: data<WrittenQuestion[]>(),
  execute: async ({ inputData: { slots, spare, accepted }, requestContext }) => {
    const run = runOf<QuizRun>(requestContext);
    const { notes, report } = run;
    const missing = slots.filter((slot) => !accepted.some((question) => question.slot.slot === slot.slot));
    const filled = await notes.step(
      '5 fill',
      missing.map(toLine),
      () => fillFromTemplates(run, missing, spare),
      (questions) => ({
        output: questions.map(({ draft }) => draft),
        warning: questions.length > 0 ? `${questions.length} from a template, because ${report.stoppedBecause}` : null,
      }),
    );
    report.acceptedFromModel = accepted.length;
    report.filledFromTemplate = filled.length;
    const count = accepted.length + filled.length;
    if (count < MIN_QUESTIONS) {
      throw new NotEnoughRulesError(`Only ${count} questions could be written without a model. A quiz needs ${MIN_QUESTIONS}.`);
    }
    return [
      ...accepted.map((question) => ({ ...question, origin: 'model' as const })),
      ...filled.map((question) => ({ ...question, origin: 'template' as const })),
    ];
  },
});

const freezeStep = createStep({
  id: 'freeze',
  description: 'Code: fixes order, weights and answer key',
  inputSchema: data<WrittenQuestion[]>(),
  outputSchema: data<Question[]>(),
  execute: async ({ inputData: questions, requestContext }) =>
    runOf<QuizRun>(requestContext).notes.step(
      '6 freeze',
      questions.map(({ draft }) => draft.prompt),
      () => freeze(questions),
      (frozen) => ({ output: frozen.map(({ position, weight, prompt, origin }) => ({ position, weight, prompt, origin })) }),
    ),
});

const writeAndCheck = createWorkflow({
  id: 'write-and-check',
  inputSchema: data<Progress>(),
  outputSchema: data<Progress>(),
  options: KEEP_NO_RUNS,
})
  .then(write)
  .then(inspect)
  .then(check)
  // The types of Mastra are looser than our compiler settings, so a workflow needs this to be a step.
  .commit() as LoopBody;

export const writeQuiz = createWorkflow({
  id: 'write-quiz',
  inputSchema: data<QuizRequest>(),
  outputSchema: data<Question[]>(),
  options: KEEP_NO_RUNS,
})
  .then(plan)
  .dountil(writeAndCheck, async ({ inputData: { open, round, stopped } }) => stopped || open.length === 0 || round >= MAX_ROUNDS)
  .then(fill)
  .then(freezeStep)
  .commit();

/** Counts the round, and sends rejected questions back with the reasons. */
function closeRound({ report }: QuizRun, progress: Progress, confirmed: QuestionToCheck[], rejected: Rejection[]): Progress {
  const accepted = [...progress.accepted, ...confirmed];
  const open = progress.open.filter((slot) => rejected.some((rejection) => rejection.slot === slot.slot));
  const corrections = rejected.map(({ slot, question, problems }) => ({ slot, question: question ?? 'none', problems }));
  if (progress.round === 1) report.acceptedAtOnce = accepted.length;
  if (progress.round === MAX_ROUNDS && open.length > 0) report.stoppedBecause = 'the models failed the checks twice';
  report.rejections.push(...rejected);
  return { ...progress, accepted, open, corrections };
}

/** Ends the loop. Templates fill the rest. */
function stop({ report }: QuizRun, progress: Progress, because: string): Progress {
  report.stoppedBecause = because;
  return { ...progress, stopped: true };
}

/** Every model failed. Any other error is a bug, so it goes on. */
function noAnswer(error: unknown): string {
  if (!(error instanceof AllModelsFailedError)) throw error;
  return `the models did not answer (${error.message})`;
}

function tryNumber({ round }: Progress): string {
  return round > 1 ? ', second try' : '';
}
