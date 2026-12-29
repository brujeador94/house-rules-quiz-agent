import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig, SETTING_NAMES } from '../src/config.ts';

const STAFF_API_KEY = 'a-staff-key-that-is-long-enough';

describe('settings', () => {
  it('work with only a staff key', () => {
    const config = loadConfig({ STAFF_API_KEY });
    assert.equal(config.questionsPerQuiz, 6);
    assert.equal(config.publicUrl, 'http://localhost:3000');
    assert.deepEqual(config.models, []);
    assert.equal(config.modelsWithoutKey.length, 4);
    assert.equal(config.publicDemo, false, 'without a booking there is no quiz');
    assert.equal(loadConfig({ STAFF_API_KEY, PUBLIC_DEMO: 'true' }).publicDemo, true);
  });

  it('stop the app when the staff key is missing or short', () => {
    assert.throws(() => loadConfig({}), (error) => error instanceof ConfigError && /npm run setup/.test(error.message));
    assert.throws(() => loadConfig({ STAFF_API_KEY: 'short' }), /at least 24 characters/);
  });

  it('treat an empty value as not set', () => {
    assert.deepEqual(loadConfig({ STAFF_API_KEY, GROQ_API_KEY: '', PUBLIC_URL: ' ' }).models, []);
  });

  it('use only the models that have a key, in the given order', () => {
    const { models } = loadConfig({
      STAFF_API_KEY,
      OPENROUTER_API_KEY: 'k1',
      GROQ_API_KEY: 'k2',
      LLM_CHAIN: 'openrouter:z-ai/glm-5.3:free, groq:openai/gpt-oss-20b',
    });
    assert.deepEqual(models.map(({ provider, model, apiKey }) => [provider, model, apiKey]), [
      ['openrouter', 'z-ai/glm-5.3:free', 'k1'],
      ['groq', 'openai/gpt-oss-20b', 'k2'],
    ]);
  });

  it('let one company write and another one check', () => {
    const [writer, checker] = loadConfig({ STAFF_API_KEY, GROQ_API_KEY: 'k1', COHERE_API_KEY: 'k2' }).models;
    assert.deepEqual([writer?.provider, checker?.provider], ['groq', 'cohere']);
  });

  it('take a model on this machine by its address, without a key', () => {
    const chain = { STAFF_API_KEY, LLM_CHAIN: 'local:gpt-oss:20b,groq:openai/gpt-oss-20b' };
    const { models } = loadConfig({ ...chain, LOCAL_MODEL_URL: 'http://localhost:11434/v1/' });
    assert.deepEqual(models.map(({ provider, model, baseUrl }) => [provider, model, baseUrl]), [['local', 'gpt-oss:20b', 'http://localhost:11434/v1']]);
    assert.deepEqual(loadConfig(chain).modelsWithoutKey, ['local:gpt-oss:20b', 'groq:openai/gpt-oss-20b']);
  });

  it('connect Langfuse only with both keys', () => {
    assert.equal(loadConfig({ STAFF_API_KEY }).langfuse, null);
    const keys = { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' };
    assert.deepEqual(loadConfig({ STAFF_API_KEY, ...keys }).langfuse, { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://cloud.langfuse.com' });
    assert.throws(() => loadConfig({ STAFF_API_KEY, LANGFUSE_PUBLIC_KEY: 'pk' }), /belong together/);
  });

  it('read the list of buildings', () => {
    const { buildings } = loadConfig({ STAFF_API_KEY, HOUSE_RULES: 'a-1=https://x.example/a.md?v=2, b-2=https://x.example/b.md' });
    assert.deepEqual(buildings, [
      { id: 'a-1', rulesUrl: 'https://x.example/a.md?v=2' },
      { id: 'b-2', rulesUrl: 'https://x.example/b.md' },
    ]);
  });

  it('name the setting that is wrong', () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ QUESTIONS_PER_QUIZ: '9' }, /QUESTIONS_PER_QUIZ/],
      [{ QUESTIONS_PER_QUIZ: '4' }, /QUESTIONS_PER_QUIZ/],
      [{ PASS_SCORE: '5' }, /PASS_SCORE/],
      [{ LLM_CHAIN: 'llama-3' }, /LLM_CHAIN/],
      [{ HOUSE_RULES: 'https://no-id.example' }, /HOUSE_RULES/],
    ];
    for (const [env, message] of cases) assert.throws(() => loadConfig({ STAFF_API_KEY, ...env }), message);
  });

  it('are all listed in .env.example, and the secret ones are empty there', () => {
    const lines = readFileSync(new URL('../.env.example', import.meta.url), 'utf8').split('\n');
    const example = new Map(lines.flatMap((line) => [...line.matchAll(/^(?:# )?([A-Z_]+)=(.*)$/g)].map(([, name = '', value = '']) => [name, value])));
    assert.deepEqual([...example.keys()].sort(), [...SETTING_NAMES].sort());
    for (const [name, value] of example) if (/KEY|SECRET|TOKEN/.test(name)) assert.equal(value, '', name);
  });
});
