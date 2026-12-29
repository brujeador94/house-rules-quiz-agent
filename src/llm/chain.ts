import type { z } from 'zod';
import { callModel, ModelCallError, type FailureKind, type ModelRef } from './client.ts';
import { toStrictJsonSchema } from './json-schema.ts';

/** What we keep about every call. No prompt text, no guest data, no keys. */
export interface CallRecord {
  runId: string;
  purpose: string;
  provider: string;
  model: string;
  servedBy: string | null;
  outcome: 'ok' | FailureKind;
  httpStatus: number | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  error: string | null;
}

/** One call with the text that went in and came out. For tracing only, we do not store it. */
export interface CallDetails extends CallRecord {
  startedAt: Date;
  endedAt: Date;
  system: string;
  user: string;
  reply: unknown;
}

export interface StructuredRequest<T> {
  runId: string;
  purpose: string;
  system: string;
  user: string;
  schemaName: string;
  /** The full shape we ask the provider for. */
  askFor: z.ZodType;
  /** The least we accept. Looser than askFor, so one bad item does not cost the good ones. */
  accept: z.ZodType<T>;
  maxOutputTokens: number;
  /** Try this model last. The checker uses it, so that a model does not check its own work. */
  avoid?: ModelRef | undefined;
  /** Gets every call made for this request, the failed ones too. */
  onCall?: ((call: CallDetails) => void) | undefined;
}

export class AllModelsFailedError extends Error {
  override name = 'AllModelsFailedError';
}

export interface ModelChain {
  readonly models: readonly ModelRef[];
  ask<T>(request: StructuredRequest<T>, deadline: AbortSignal): Promise<{ data: T; model: ModelRef }>;
}

/**
 * An ordered list of models. A call goes to the first one. On a timeout, an HTTP error or a reply
 * that does not fit the schema, it goes to the next one. There is no waiting and no retry on the
 * same model: on a free tier the next model is faster than the end of a rate limit.
 */
export function createModelChain(options: {
  models: readonly ModelRef[];
  timeoutMs: number;
  onCall?: (record: CallRecord) => void;
}): ModelChain {
  const { models, timeoutMs, onCall } = options;
  return {
    models,
    async ask(request, deadline) {
      const { avoid } = request;
      const order = avoid ? [...models.filter((m) => m !== avoid), ...models.filter((m) => m === avoid)] : models;
      const failures: string[] = [];

      for (const model of order) {
        if (deadline.aborted) break;
        const startedAt = new Date();
        const clock = performance.now();
        const report = (result: Pick<CallRecord, 'outcome'> & Partial<CallRecord>, reply: unknown): void => {
          const record: CallRecord = {
            runId: request.runId,
            purpose: request.purpose,
            provider: model.provider,
            model: model.model,
            servedBy: null,
            latencyMs: Math.round(performance.now() - clock),
            httpStatus: null,
            inputTokens: null,
            outputTokens: null,
            error: null,
            ...result,
          };
          onCall?.(record);
          const { system, user } = request;
          request.onCall?.({ ...record, startedAt, endedAt: new Date(), system, user, reply });
        };

        try {
          const reply = await callModel(
            model,
            {
              system: request.system,
              user: request.user,
              schemaName: request.schemaName,
              jsonSchema: toStrictJsonSchema(request.askFor),
              maxOutputTokens: request.maxOutputTokens,
            },
            AbortSignal.any([deadline, AbortSignal.timeout(timeoutMs)]),
          );
          const parsed = request.accept.safeParse(reply.json);
          if (!parsed.success) {
            const message = `The reply does not fit the schema: ${parsed.error.issues[0]?.message}`;
            throw new ModelCallError('invalid_output', message, 200, reply.json);
          }
          const { servedBy, inputTokens, outputTokens } = reply;
          report({ outcome: 'ok', httpStatus: 200, servedBy, inputTokens, outputTokens }, reply.json);
          return { data: parsed.data, model };
        } catch (error) {
          if (!(error instanceof ModelCallError)) throw error;
          report({ outcome: error.kind, httpStatus: error.httpStatus, error: error.message }, error.reply);
          failures.push(`${model.provider}:${model.model} ${error.kind}`);
        }
      }
      throw new AllModelsFailedError(failures.join('; ') || 'No model is configured');
    },
  };
}
