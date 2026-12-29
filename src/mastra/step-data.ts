import { RequestContext } from '@mastra/core/request-context';
import { z } from 'zod';

/**
 * The type of what one step hands to the next. It is made by our own code, so TypeScript is enough.
 * What a model returns is a different matter: that is validated in src/agent/reply-form.ts.
 */
export const data = <T>() => z.custom<T>();

/**
 * Mastra would keep every finished run in memory: the memory grows, and the question of a guest stays there
 * as it was typed. Our own database has the result, so nothing is kept. A step that waits for a person, such
 * as the approval of a new quiz, needs the opposite: a storage, and `true` for the runs that wait.
 */
export const KEEP_NO_RUNS = { shouldPersistSnapshot: () => false };

/**
 * What a run needs in every step: model keys, time limit, notes. Mastra can store what goes from step to
 * step, so these stay out of it.
 */
export function contextFor<Run>(run: Run): RequestContext {
  const context = new RequestContext();
  context.set('run', run);
  return context;
}

export function runOf<Run>(context: Pick<RequestContext, 'get'>): Run {
  return context.get('run') as Run;
}
