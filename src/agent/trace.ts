import type { CallDetails } from '../llm/chain.ts';

/**
 * What one run of the agent did, step by step, with the text that went in and came out. The agent
 * only takes notes here. Where they go is decided outside, see src/observability.
 *
 * A trace holds rules, questions and answers. Nothing in it says which guest it was for.
 */
export interface RunTrace {
  runId: string;
  startedAt: Date;
  endedAt: Date;
  steps: TracedStep[];
}

export interface TracedStep {
  name: string;
  startedAt: Date;
  endedAt: Date;
  input: unknown;
  output: unknown;
  /** Something was not good enough here: a rejected question, or a step that failed. */
  warning: string | null;
  calls: CallDetails[];
}

export interface Notes {
  trace: RunTrace;
  /** Runs one step and notes when it ran, what went in and what came out. */
  step<T>(
    name: string,
    input: unknown,
    work: (onCall: (call: CallDetails) => void) => T | Promise<T>,
    describe: (result: T) => { output: unknown; warning?: string | null },
  ): Promise<T>;
}

export function takeNotes(runId: string): Notes {
  const now = new Date();
  const trace: RunTrace = { runId, startedAt: now, endedAt: now, steps: [] };
  return {
    trace,
    async step(name, input, work, describe) {
      // Several steps fit into one millisecond. One more for each keeps them in order when they are
      // sorted by their start.
      const last = trace.steps.at(-1);
      const startedAt = new Date(Math.max(Date.now(), last ? last.startedAt.getTime() + 1 : 0));
      const step: TracedStep = { name, startedAt, endedAt: startedAt, input, output: null, warning: null, calls: [] };
      trace.steps.push(step);
      try {
        const result = await work((call) => step.calls.push(call));
        Object.assign(step, describe(result));
        return result;
      } catch (error) {
        step.warning = error instanceof Error ? error.message : 'unknown error';
        throw error;
      } finally {
        step.endedAt = new Date(Math.max(Date.now(), startedAt.getTime()));
        trace.endedAt = step.endedAt;
      }
    },
  };
}
