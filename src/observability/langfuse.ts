import { LangfuseSpanProcessor } from '@langfuse/otel';
import { propagateAttributes, setLangfuseTracerProvider, startObservation } from '@langfuse/tracing';
import { setGlobalErrorHandler } from '@opentelemetry/core';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { RunTrace, TracedStep } from '../agent/trace.ts';
import type { CallDetails } from '../llm/chain.ts';

/**
 * Sends every run of the agent to Langfuse: one trace per run, one entry per step, one per model
 * call. It is optional and works in the background. If Langfuse is down, the log says so and the
 * guest notices nothing.
 *
 * What leaves our server is the rules page, the questions about it and the answers of the models.
 * No booking reference, no score, no link.
 */
export interface LangfuseSettings {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
}

/** What the run was about. These are the words people search and filter by in Langfuse. */
export interface TraceInfo {
  name: string;
  tags: string[];
  /** Version of the prompts, so two versions can be compared. */
  version: string;
  input: unknown;
  output: unknown;
  metadata: Record<string, unknown>;
  warning: string | null;
}

export interface TraceSink {
  send(trace: RunTrace, info: TraceInfo): void;
  /** Start of the address of a trace. The ID of the run without dashes comes behind it. */
  tracesUrl(): string | null;
  /** Why Langfuse gets nothing, or null when it is connected. */
  problem(): string | null;
  /** Sends what is still waiting. Takes 3 seconds at most. */
  close(): Promise<void>;
}

const ASK_AGAIN_MS = 60_000;

export function connectLangfuse(settings: LangfuseSettings, onProblem: (message: string) => void): TraceSink {
  const provider = new NodeTracerProvider({ spanProcessors: [new LangfuseSpanProcessor(settings)] });
  provider.register();
  setLangfuseTracerProvider(provider);
  const report = (error: unknown): void => onProblem(error instanceof Error ? error.message : String(error));
  setGlobalErrorHandler(report);

  // The keys belong to one project. Asking for its ID gives us the links, and shows if the keys are right.
  let tracesUrl: string | null = null;
  let problem: string | null = null;
  let askedAt = 0;
  function connect(): void {
    askedAt = Date.now();
    findProjectId(settings).then(
      (id) => {
        tracesUrl = `${settings.baseUrl}/project/${id}/traces/`;
        problem = null;
      },
      (error) => {
        problem = error instanceof Error ? error.message : String(error);
        report(error);
      },
    );
  }
  connect();

  return {
    tracesUrl: () => tracesUrl,
    problem() {
      // Langfuse can be back in the meantime. Whoever looks at the dashboard starts the next try.
      if (problem && Date.now() - askedAt > ASK_AGAIN_MS) connect();
      return problem;
    },
    send(trace, info) {
      const { name, tags, version } = info;
      propagateAttributes({ traceName: name, tags, version }, () => {
        const root = startObservation(
          name,
          { input: info.input, output: info.output, metadata: info.metadata, ...level(info.warning, 'WARNING') },
          { asType: 'agent', startTime: trace.startedAt, parentSpanContext: traceStart(trace.runId) },
        );
        for (const step of trace.steps) sendStep(step, root.otelSpan.spanContext());
        root.end(trace.endedAt);
      });
    },
    async close() {
      // Wrong keys or a server that is gone must not stop the app from stopping.
      const sent = provider.shutdown().catch(report);
      await Promise.race([sent, new Promise((resolve) => setTimeout(resolve, 3_000).unref())]);
    },
  };
}

async function findProjectId({ publicKey, secretKey, baseUrl }: LangfuseSettings): Promise<string> {
  const authorization = `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString('base64')}`;
  const response = await fetch(`${baseUrl}/api/public/projects`, { headers: { authorization }, signal: AbortSignal.timeout(5_000) }).catch(() => {
    throw new Error(`${baseUrl} cannot be reached`);
  });
  if (!response.ok) throw new Error(`${baseUrl} refused the keys with HTTP ${response.status}`);
  const { data } = (await response.json()) as { data: Array<{ id: string }> };
  if (!data[0]) throw new Error('These keys belong to no project');
  return data[0].id;
}

type Parent = NonNullable<NonNullable<Parameters<typeof startObservation>[2]>['parentSpanContext']>;

/** The trace gets the ID of the run in our own database, so each side can find the other. */
function traceStart(runId: string): Parent {
  // The span ID is a placeholder. Only the trace ID and the "sampled" flag matter here.
  return { traceId: runId.replaceAll('-', ''), spanId: '0123456789abcdef', traceFlags: 1 };
}

function sendStep(step: TracedStep, parentSpanContext: Parent): void {
  const attributes = { input: step.input, output: step.output, ...level(step.warning, 'WARNING') };
  const options = { startTime: step.startedAt, parentSpanContext };
  // Langfuse shows the steps that judge with their own icon.
  const observation = /inspect|check|mask/.test(step.name)
    ? startObservation(step.name, attributes, { ...options, asType: 'guardrail' })
    : startObservation(step.name, attributes, { ...options, asType: 'chain' });
  for (const call of step.calls) sendCall(call, observation.otelSpan.spanContext());
  observation.end(step.endedAt);
}

function sendCall(call: CallDetails, parentSpanContext: Parent): void {
  startObservation(
    `${call.provider}:${call.model}`,
    {
      model: call.model,
      input: [
        { role: 'system', content: call.system },
        { role: 'user', content: call.user },
      ],
      output: call.reply,
      usageDetails: { input: call.inputTokens ?? 0, output: call.outputTokens ?? 0 },
      metadata: { purpose: call.purpose, servedBy: call.servedBy, httpStatus: call.httpStatus },
      ...level(call.outcome === 'ok' ? null : `${call.outcome}: ${call.error}`, 'ERROR'),
    },
    { asType: 'generation', startTime: call.startedAt, parentSpanContext },
  ).end(call.endedAt);
}

function level(message: string | null, name: 'WARNING' | 'ERROR'): { level?: 'WARNING' | 'ERROR'; statusMessage?: string } {
  return message === null ? {} : { level: name, statusMessage: message };
}
