import { randomUUID } from 'node:crypto';
import type { HouseRules } from '../domain/quiz.ts';
import type { ModelChain } from '../llm/chain.ts';
import { mastra } from '../mastra/index.ts';
import { contextFor } from '../mastra/step-data.ts';
import type { Answer, AnswerOutcome, AnswerRun } from './answer-steps.ts';
import { takeNotes, type RunTrace } from './trace.ts';

export type { AnswerOutcome };

export interface RuleAnswer extends Answer {
  runId: string;
  trace: RunTrace;
}

/** Runs the workflow of src/mastra/workflows/answer-question.ts once. */
export async function answerQuestion(
  { house, question }: { house: HouseRules; question: string },
  { chain, deadlineMs }: { chain: ModelChain; deadlineMs: number },
): Promise<RuleAnswer> {
  const runId = randomUUID();
  const notes = takeNotes(runId);
  const requestContext = contextFor<AnswerRun>({ runId, house, chain, deadline: AbortSignal.timeout(deadlineMs), notes });
  const run = await mastra.getWorkflow('answerQuestion').createRun({ runId });
  const result = await run.start({ inputData: { question }, requestContext });
  if (result.status !== 'success') {
    throw new Error(result.status === 'failed' ? result.error.message : `The workflow ended as ${result.status}`);
  }
  return { ...result.result, runId, trace: notes.trace };
}
