import { randomUUID } from 'node:crypto';
import type { Question } from '../domain/quiz.ts';
import type { ModelChain } from '../llm/chain.ts';
import { mastra } from '../mastra/index.ts';
import { contextFor } from '../mastra/step-data.ts';
import { NotEnoughRulesError } from './plan.ts';
import type { GenerationReport, QuizRequest, QuizRun } from './quiz-steps.ts';
import type { Random } from './random.ts';
import { takeNotes, type RunTrace } from './trace.ts';

export type { GenerationReport, QuizRequest };

export interface GeneratedQuiz {
  questions: Question[];
  origin: 'model' | 'mixed' | 'template';
  report: GenerationReport;
  trace: RunTrace;
}

export interface GenerateDeps {
  chain: ModelChain;
  /** Time for all model work together. The template writer needs none of it. */
  deadlineMs: number;
  random?: Random;
}

/** Runs the workflow of src/mastra/workflows/write-quiz.ts once. */
export async function generateQuiz(request: QuizRequest, deps: GenerateDeps): Promise<GeneratedQuiz> {
  const startedAt = performance.now();
  const runId = randomUUID();
  const report: GenerationReport = {
    runId,
    modelsAvailable: deps.chain.models.length > 0,
    writers: [],
    checkers: [],
    independentCheck: null,
    acceptedFromModel: 0,
    acceptedAtOnce: 0,
    filledFromTemplate: 0,
    rejections: [],
    stoppedBecause: null,
    durationMs: 0,
  };
  const notes = takeNotes(runId);
  const requestContext = contextFor<QuizRun>({
    house: request.house,
    mustAsk: request.askFirst ?? new Set(),
    chain: deps.chain,
    deadline: AbortSignal.timeout(deps.deadlineMs),
    random: deps.random ?? Math.random,
    report,
    notes,
    writer: undefined,
  });

  const run = await mastra.getWorkflow('writeQuiz').createRun({ runId });
  const result = await run.start({ inputData: request, requestContext });
  if (result.status !== 'success') {
    // Mastra hands an error over as plain data. Its class is gone, its name is not.
    const { name, message } = result.status === 'failed' ? result.error : new Error(`The workflow ended as ${result.status}`);
    throw name === 'NotEnoughRulesError' ? new NotEnoughRulesError(message) : new Error(message);
  }

  report.durationMs = Math.round(performance.now() - startedAt);
  return {
    questions: result.result,
    origin: report.filledFromTemplate === 0 ? 'model' : report.acceptedFromModel === 0 ? 'template' : 'mixed',
    report,
    trace: notes.trace,
  };
}
