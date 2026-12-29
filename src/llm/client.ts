/**
 * One call to one model. All providers share the chat-completions format of OpenAI, with small
 * differences. So one small client serves them, and the timeout and the errors are ours to control.
 */

export interface ModelRef {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
}

export interface ModelRequest {
  system: string;
  user: string;
  /** JSON Schema for the reply. The provider enforces it if it can. We check the reply anyway. */
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface ModelReply {
  json: unknown;
  /** A router such as openrouter/free reports which model really answered. */
  servedBy: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Why the provider refused the stricter forms of the request, if it did. */
  refused: string[];
}

export type FailureKind = 'timeout' | 'rate_limited' | 'http_error' | 'network_error' | 'invalid_output';

export class ModelCallError extends Error {
  override name = 'ModelCallError';
  readonly kind: FailureKind;
  readonly httpStatus: number | null;
  /** What the model said, when it answered with something we cannot use. */
  readonly reply: unknown;

  constructor(kind: FailureKind, message: string, httpStatus: number | null = null, reply: unknown = null) {
    super(message);
    this.kind = kind;
    this.httpStatus = httpStatus;
    this.reply = reply;
  }
}

export async function callModel(target: ModelRef, request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
  const [first, ...plainer] = requestForms(target, request);
  let { status, body } = await post(target, first, signal);
  const reason = (): string => `HTTP ${status}: ${reasonIn(body, target.apiKey)}`;
  const refused: string[] = [];
  for (const form of plainer) {
    // Only these two mean that the provider does not like how we ask.
    if (status !== 400 && status !== 422) break;
    refused.push(reason());
    ({ status, body } = await post(target, form, signal));
  }
  if (status !== 200) throw new ModelCallError(status === 429 ? 'rate_limited' : 'http_error', reason(), status);
  return { ...readReply(body), refused };
}

async function post(target: ModelRef, question: Record<string, unknown>, signal: AbortSignal): Promise<{ status: number; body: string }> {
  try {
    const response = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${target.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(question),
      signal,
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    if (signal.aborted) throw new ModelCallError('timeout', 'No answer in time');
    throw new ModelCallError('network_error', error instanceof Error ? error.message : 'Network error');
  }
}

/** The sentence that says why. Some providers repeat the end of a wrong key in it, and that has no place in a log. */
function reasonIn(body: string, apiKey: string): string {
  let reason = body;
  try {
    const { error, message } = JSON.parse(body) as { error?: string | { message?: string }; message?: string };
    reason = (typeof error === 'string' ? error : error?.message) ?? message ?? body;
  } catch {
    // Not JSON, for example the error page of a proxy. Then we keep the text as it is.
  }
  const withoutKey = apiKey.length < 16 ? reason : reason.replaceAll(apiKey, '[key]');
  return withoutKey.replace(/\S*\*{3,}\S*/g, '[key]').slice(0, 300);
}

type Forms = [Record<string, unknown>, ...Array<Record<string, unknown>>];

/** The request, and for Cohere also plainer ones to fall back to. */
function requestForms(target: ModelRef, request: ModelRequest): Forms {
  return target.provider === 'cohere' ? cohereForms(target, request) : [requestBody(target, request)];
}

/**
 * The guide of Cohere, its API reference and its server describe the schema in three different ways. So
 * we start with the form that its server knows, and go to plain JSON when it refuses. The schema also
 * stands in the text, and we check the form of every reply ourselves anyway.
 */
function cohereForms(target: ModelRef, request: ModelRequest): Forms {
  const common = {
    model: target.model,
    temperature: 0.3,
    // It has its own names for the system message and for the token limit.
    messages: [
      { role: 'developer', content: `${request.system}\n\nReply with one JSON object that fits this JSON Schema:\n${JSON.stringify(request.jsonSchema)}` },
      { role: 'user', content: request.user },
    ],
    // Room for its newer models, which think first and count that too. The default one answers directly.
    max_tokens: request.maxOutputTokens * 2,
  };
  return [
    { ...common, response_format: { type: 'json_schema', json_schema: { name: request.schemaName, schema: request.jsonSchema } } },
    { ...common, response_format: { type: 'json_object' } },
  ];
}

function requestBody(target: ModelRef, request: ModelRequest): Record<string, unknown> {
  const common = {
    model: target.model,
    messages: [
      { role: 'system', content: request.system },
      { role: 'user', content: request.user },
    ],
    temperature: 0.3,
    response_format: {
      type: 'json_schema',
      json_schema: { name: request.schemaName, strict: true, schema: request.jsonSchema },
    },
  };
  // Reasoning models spend output tokens before they answer. The task is short, so keep that low.
  if (target.provider === 'openrouter') {
    return {
      ...common,
      // No tight per-minute token limit here, and its free models reason more. Leave them room.
      max_tokens: request.maxOutputTokens * 3,
      reasoning: { effort: 'low' },
      // Only route to a host that supports every parameter above, the JSON schema included.
      provider: { require_parameters: true },
    };
  }
  return {
    ...common,
    max_completion_tokens: request.maxOutputTokens,
    ...(/gpt-oss|qwen3/.test(target.model) ? { reasoning_effort: 'low' } : {}),
  };
}

function readReply(body: string): Omit<ModelReply, 'refused'> {
  const envelope = parseJson(body) as {
    model?: string;
    choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  } | null;
  const content = envelope?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new ModelCallError('invalid_output', 'The model returned an empty reply', 200);
  }
  const isCut = envelope?.choices?.[0]?.finish_reason === 'length';
  return {
    json: parseJson(unwrap(plainText(content)), isCut ? 'The reply was cut off at the token limit' : undefined),
    servedBy: envelope?.model ?? null,
    inputTokens: envelope?.usage?.prompt_tokens ?? null,
    outputTokens: envelope?.usage?.completion_tokens ?? null,
  };
}

/** Some models write hyphens and spaces that never break. They look the same and compare differently. */
function plainText(content: string): string {
  return content.replace(/[\u2010\u2011]/g, '-').replace(/[\u00a0\u202f]/g, ' ');
}

/** Some models put the JSON inside a code fence or add a sentence around it. */
function unwrap(content: string): string {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  return start >= 0 && end > start ? content.slice(start, end + 1) : content;
}

function parseJson(text: string, problem = 'The reply is not valid JSON'): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ModelCallError('invalid_output', problem, 200, text);
  }
}
