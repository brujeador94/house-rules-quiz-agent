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
  let status: number;
  let body: string;
  try {
    const response = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${target.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(requestBody(target, request)),
      signal,
    });
    status = response.status;
    body = await response.text();
  } catch (error) {
    if (signal.aborted) throw new ModelCallError('timeout', 'No answer in time');
    throw new ModelCallError('network_error', error instanceof Error ? error.message : 'Network error');
  }

  if (status !== 200) {
    throw new ModelCallError(status === 429 ? 'rate_limited' : 'http_error', `HTTP ${status}: ${body.slice(0, 300)}`, status);
  }
  return readReply(body);
}

function requestBody(target: ModelRef, request: ModelRequest): Record<string, unknown> {
  if (target.provider === 'cohere') {
    return {
      model: target.model,
      temperature: 0.3,
      // Cohere has its own names for three things: the system message, the schema and the token limit.
      messages: [
        { role: 'developer', content: request.system },
        { role: 'user', content: request.user },
      ],
      response_format: { type: 'json_object', schema: request.jsonSchema },
      max_tokens: request.maxOutputTokens,
      // The newer models think before they answer unless we say no. A guest who waits has no time for that.
      ...(/^command-a-(plus|reasoning)/.test(target.model) ? { reasoning_effort: 'none' } : {}),
    };
  }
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

function readReply(body: string): ModelReply {
  const envelope = parseJson(body) as {
    model?: string;
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  } | null;
  const content = envelope?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new ModelCallError('invalid_output', 'The model returned an empty reply', 200);
  }
  return {
    json: parseJson(unwrap(plainText(content))),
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

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ModelCallError('invalid_output', 'The reply is not valid JSON', 200, text);
  }
}
