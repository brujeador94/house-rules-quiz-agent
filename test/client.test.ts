import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { callModel, type ModelRequest } from '../src/llm/client.ts';
import { listen, stop } from './helpers/house-rules.ts';

/** What Cohere documents for its OpenAI-compatible address. Anything else could be an error there. */
const COHERE_TAKES = ['model', 'messages', 'temperature', 'response_format', 'max_tokens', 'reasoning_effort'];

describe('one call to a model', () => {
  let body: Record<string, any> = {};
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    response.end(JSON.stringify({ choices: [{ message: { content: '{"fine": true}' } }], usage: { prompt_tokens: 9, completion_tokens: 3 } }));
  });
  let baseUrl = '';
  before(async () => {
    baseUrl = `http://127.0.0.1:${await listen(server)}`;
  });
  after(() => stop(server));

  const jsonSchema = { type: 'object', properties: { fine: { type: 'boolean' } }, required: ['fine'], additionalProperties: false };
  const request: ModelRequest = { system: 'Be brief.', user: 'Fine?', schemaName: 'test', jsonSchema, maxOutputTokens: 100 };
  const send = (provider: string, model: string) => callModel({ provider, model, baseUrl, apiKey: 'key' }, request, AbortSignal.timeout(2_000));

  it('speaks the dialect of Cohere, and tells the newer models not to think first', async () => {
    const reply = await send('cohere', 'command-a-plus-05-2026');
    assert.deepEqual([reply.json, reply.inputTokens, reply.outputTokens], [{ fine: true }, 9, 3]);
    assert.deepEqual(Object.keys(body).filter((name) => !COHERE_TAKES.includes(name)), []);
    assert.deepEqual(body['messages'].map((message: { role: string }) => message.role), ['developer', 'user']);
    assert.deepEqual(body['response_format'], { type: 'json_object', schema: jsonSchema });
    assert.deepEqual([body['max_tokens'], body['reasoning_effort']], [100, 'none']);

    await send('cohere', 'command-a-03-2025');
    assert.equal('reasoning_effort' in body, false, 'this model cannot think, so it is not asked about it');
  });

  it('asks Groq and OpenRouter for a strict schema', async () => {
    const strict = { type: 'json_schema', json_schema: { name: 'test', strict: true, schema: jsonSchema } };
    await send('groq', 'openai/gpt-oss-120b');
    assert.deepEqual([body['response_format'], body['max_completion_tokens'], body['reasoning_effort']], [strict, 100, 'low']);
    await send('openrouter', 'openrouter/free');
    assert.deepEqual([body['response_format'], body['provider']], [strict, { require_parameters: true }]);
  });
});
