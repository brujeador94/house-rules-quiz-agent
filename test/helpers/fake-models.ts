import { createServer } from 'node:http';
import type { ModelRef } from '../../src/llm/client.ts';
import { listen, stop } from './house-rules.ts';

/**
 * A server that speaks the chat-completions format of Groq, Cohere and OpenRouter, so the tests cover the
 * real HTTP client. By default it plays a good writer and a good checker. A test can replace any
 * reply with a bad one.
 */

/** The reply of a writer or a checker: one entry per slot, "slot_1" and so on. */
export type SlotReplies = Record<string, Record<string, unknown>>;

export interface FakeRequest {
  model: string;
  /** What the call is for, read from the shape of the reply that it asks for. */
  task: 'write' | 'check' | 'answer';
  system: string;
  user: string;
  body: Record<string, unknown>;
}

export type FakeReply = { content: string } | { status: number; body?: string } | { hangMs: number };

export interface FakeModels {
  models: ModelRef[];
  requests: FakeRequest[];
  /** Return a reply to replace the good one, or undefined to keep it. */
  behave: (custom: (request: FakeRequest, good: () => string) => FakeReply | undefined) => void;
  close: () => Promise<void>;
}

export async function startFakeModels(names: string[] = ['model-a', 'model-b']): Promise<FakeModels> {
  const requests: FakeRequest[] = [];
  const answerKey = new Map<string, { ruleIds: string[]; correct: Set<string> }>();
  let custom: Parameters<FakeModels['behave']>[0] = () => undefined;

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const [system, user] = body.messages.map((message: { content: string }) => message.content);
    const task = taskOf(body.response_format);
    const call: FakeRequest = { model: body.model, task, system, user, body };
    requests.push(call);

    const good = (): string =>
      task === 'write' ? goodQuestions(user, answerKey) : task === 'check' ? goodAnswers(user, answerKey) : firstRule(user);
    const reply = custom(call, good) ?? { content: good() };
    if ('hangMs' in reply) {
      setTimeout(() => response.end(), reply.hangMs).unref();
      return;
    }
    if ('status' in reply) {
      response.writeHead(reply.status).end(reply.body ?? '{"error":{"message":"fake failure"}}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: reply.content } }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
    );
  });

  const baseUrl = `http://127.0.0.1:${await listen(server)}`;
  return {
    models: names.map((model) => ({ provider: 'fake', model, baseUrl, apiKey: 'test-key' })),
    requests,
    behave: (next) => {
      custom = next;
    },
    close: () => stop(server),
  };
}

type Schema = { properties: Record<string, Schema> };

/** Cohere gets the schema itself where the others get a name and a schema. */
function taskOf(format: { json_schema: Schema | { schema: Schema } }): FakeRequest['task'] {
  const fields = ('schema' in format.json_schema ? format.json_schema.schema : format.json_schema).properties;
  if ('answer' in fields) return 'answer';
  return Object.values(fields).some((slot) => 'question' in slot.properties) ? 'write' : 'check';
}

/** Answers every question about the rules with the first rule of the page. */
function firstRule(user: string): string {
  const [, id = '', text = ''] = /^(R\d+) \[.*?\] (.*)$/m.exec(user) ?? [];
  return JSON.stringify({ rule_ids: [id], answer: text });
}

type AnswerKey = Map<string, { ruleIds: string[]; correct: Set<string> }>;

/** One valid question per slot: the rule itself is right, three invented sentences of its length are wrong. */
function goodQuestions(user: string, answerKey: AnswerKey): string {
  const rules = new Map([...user.matchAll(/^(R\d+) \[.*?\] (.*)$/gm)].map(([, id = '', text = '']) => [id, text]));
  const questions = [...user.matchAll(/^(slot_\d+): (?:single|multiple), rules (R\d+(?: and R\d+)?)/gm)].map(([, slot = '', ids = '']) => {
    const ruleIds = ids.split(' and ');
    const question = `What does the building say about case ${ruleIds.join(' plus ')}?`.replace(/R(\d+)/g, 'number $1');
    const correct = ruleIds.map((id) => (rules.get(id) ?? '').slice(0, 170));
    answerKey.set(question, { ruleIds, correct: new Set(correct) });
    const wrong = INVENTED.slice(0, 4 - correct.length);
    return [slot, { question, ...numbered('correct_answer', correct), ...numbered('wrong_answer', wrong) }];
  });
  return JSON.stringify(Object.fromEntries(questions));
}

const INVENTED = [
  'The building says nothing about it, so every guest decides what is best during the stay',
  'The guests of one floor talk about it and decide among themselves on the day they arrive',
  'It depends on the weather and on the season, and a sign at the door shows it each morning',
];
const numbered = (name: string, texts: string[]): Record<string, string> =>
  Object.fromEntries(texts.map((text, index) => [`${name}_${index + 1}`, text]));

/** Answers like a careful reader. It only finds questions that the good writer wrote. */
function goodAnswers(user: string, answerKey: AnswerKey): string {
  const block = /<questions>\n([\s\S]*)<\/questions>/.exec(user)?.[1] ?? '';
  const answers = block.split('\n\n').filter((part) => part.trim()).map((part) => {
    const [head = '', ...options] = part.trim().split('\n');
    const [, slot = '', question = ''] = /^(slot_\d+): (.*)$/.exec(head) ?? [];
    const known = answerKey.get(question);
    const verdicts = options.flatMap((option) => {
      const letter = option.charAt(0);
      return [[`about_${letter}`, 'what the rules say'], [letter, known?.correct.has(option.slice(3)) ?? false]];
    });
    return [slot, { rule_ids: known?.ruleIds ?? [], ...Object.fromEntries(verdicts) }];
  });
  return JSON.stringify(Object.fromEntries(answers));
}

/** Changes the reply for one slot and leaves the others good. */
export function changeSlot(good: string, slot: number, change: Record<string, unknown>): string {
  const reply = JSON.parse(good) as SlotReplies;
  return JSON.stringify({ ...reply, [`slot_${slot}`]: { ...reply[`slot_${slot}`], ...change } });
}
