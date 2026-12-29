import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { callModel, type ModelRequest } from '../src/llm/client.ts';
import { listen, stop } from './helpers/house-rules.ts';

/** What Cohere takes at its OpenAI-compatible address. Anything else is an error there. */
const COHERE_TAKES = ['model', 'messages', 'temperature', 'response_format', 'max_tokens'];

describe('one call to a model', () => {
  let body: Record<string, any> = {};
  let refuse: (body: Record<string, any>) => { status: number; reply: string } | undefined = () => undefined;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const refused = refuse(body);
    if (refused) response.writeHead(refused.status).end(refused.reply);
    else response.end(JSON.stringify({ choices: [{ message: { content: '{"fine": true}' } }], usage: { prompt_tokens: 9, completion_tokens: 3 } }));
  });
  let baseUrl = '';
  before(async () => {
    baseUrl = `http://127.0.0.1:${await listen(server)}`;
  });
  after(() => stop(server));

  const jsonSchema = { type: 'object', properties: { fine: { type: 'boolean' } }, required: ['fine'], additionalProperties: false };
  const request: ModelRequest = { system: 'Be brief.', user: 'Fine?', schemaName: 'test', jsonSchema, maxOutputTokens: 100 };
  const send = (provider: string, model: string, apiKey = 'key') => callModel({ provider, model, baseUrl, apiKey }, request, AbortSignal.timeout(2_000));

  it('speaks the dialect of Cohere, and keeps its reason for a refused key without any part of the key', async () => {
    const reply = await send('cohere', 'command-a-03-2025');
    assert.deepEqual([reply.json, reply.inputTokens, reply.outputTokens], [{ fine: true }, 9, 3]);
    assert.deepEqual(Object.keys(body).filter((name) => !COHERE_TAKES.includes(name)), []);
    assert.deepEqual(body['messages'].map((message: { role: string }) => message.role), ['developer', 'user']);
    assert.deepEqual(body['response_format'], { type: 'json_schema', json_schema: { name: 'test', schema: jsonSchema } });
    assert.ok(body['messages'][0].content.endsWith(JSON.stringify(jsonSchema)), 'the schema also stands in the text');
    assert.deepEqual([body['max_tokens'], reply.refused], [200, []]);

    // The first is what Cohere really answers. It repeats the end of the key.
    const apiKey = 'a-key-of-twenty-signs';
    for (const [reply, reason] of [
      ['{"error":{"message":"Incorrect API key provided: ****************igns. You can find it online.","code":401},"id":"1"}', 'HTTP 401: Incorrect API key provided: [key] You can find it online.'],
      [`{"message":"invalid api token ${apiKey}"}`, 'HTTP 401: invalid api token [key]'],
      ['<h1>Who are you?</h1>', 'HTTP 401: <h1>Who are you?</h1>'],
    ] as const) {
      refuse = () => ({ status: 401, reply });
      await assert.rejects(send('cohere', 'command-a-03-2025', apiKey), { kind: 'http_error', httpStatus: 401, message: reason });
    }

    // The first live run: its server refused the form that its guide shows. Now a plainer one follows.
    const unknown = { status: 422, reply: `{"error":{"message":"unknown field: parameter 'response_format.schema' is not a valid field","code":422}}` };
    const before = structuredClone(request);
    refuse = ({ response_format }) => (response_format.json_schema ? unknown : undefined);
    const plain = await send('cohere', 'command-a-03-2025');
    assert.deepEqual([plain.json, plain.refused.length, body['response_format']], [{ fine: true }, 1, { type: 'json_object' }]);
    refuse = () => unknown;
    await assert.rejects(send('cohere', 'command-a-03-2025'), { kind: 'http_error', httpStatus: 422 });
    // The third live run: a model that thinks first ran out of tokens in the middle of its answer.
    refuse = () => ({ status: 200, reply: JSON.stringify({ choices: [{ message: { content: '{"fine": tr' }, finish_reason: 'length' }] }) });
    await assert.rejects(send('cohere', 'command-a-03-2025'), { kind: 'invalid_output', message: 'The reply was cut off at the token limit' });
    assert.deepEqual(request, before, 'the next model gets the request as it was');
    refuse = () => undefined;
  });

  it('asks Groq and OpenRouter for a strict schema', async () => {
    const strict = { type: 'json_schema', json_schema: { name: 'test', strict: true, schema: jsonSchema } };
    await send('groq', 'openai/gpt-oss-120b');
    assert.deepEqual([body['response_format'], body['max_completion_tokens'], body['reasoning_effort']], [strict, 100, 'low']);
    await send('openrouter', 'openrouter/free');
    assert.deepEqual([body['response_format'], body['provider']], [strict, { require_parameters: true }]);
  });
});
