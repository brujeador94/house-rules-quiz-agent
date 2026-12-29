import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { MonitoringReply, StaffQuiz } from '../src/http/contracts.ts';
import { startTestApp } from './helpers/app.ts';
import { changeSlot, startFakeModels } from './helpers/fake-models.ts';
import { listen, stop } from './helpers/house-rules.ts';

interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  attributes: Array<{ key: string; value: { stringValue?: string } }>;
}

/** A server in the place of Langfuse. It keeps every entry that arrives. */
async function startReceiver(status = 200) {
  const spans: Span[] = [];
  const keys = new Set<string>();
  const server = createServer(async (request, response) => {
    if (request.url === '/api/public/projects') {
      response.writeHead(status, { 'content-type': 'application/json' }).end('{"data": [{"id": "project-1"}]}');
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    keys.add(request.headers.authorization ?? '');
    const raw = Buffer.concat(chunks);
    const body = JSON.parse((request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'));
    for (const resource of body.resourceSpans) for (const scope of resource.scopeSpans) spans.push(...scope.spans);
    response.writeHead(status, { 'content-type': 'application/json' }).end('{}');
  });
  const baseUrl = `http://127.0.0.1:${await listen(server)}`;
  return { spans, keys, settings: { publicKey: 'pk-test', secretKey: 'sk-test', baseUrl }, close: () => stop(server) };
}

const valueOf = (span: Span | undefined, key: string): string => span?.attributes.find((item) => item.key === key)?.value.stringValue ?? '';

describe('Langfuse', () => {
  it('gets every step and every model call of a quiz, and nothing about the guest', async (t) => {
    const receiver = await startReceiver();
    const fake = await startFakeModels();
    const test = await startTestApp({ models: fake.models, langfuse: receiver.settings });
    t.after(async () => {
      // Closed below already, unless something failed before that. An open app would keep the test running.
      await test.close().catch(() => undefined);
      await fake.close();
      await receiver.close();
    });
    fake.behave((request) => (request.model === 'model-a' && request.task === 'write' ? { status: 429 } : undefined));
    const token = await test.invite('BOOK-SECRET-1');
    const quiz = (await test.staff<StaffQuiz>('GET', '/buildings/harbor-lofts/quiz')).body;
    await test.guest(token, 'POST', '/attempts', {});
    await test.play(token, () => 'wrong');
    await test.guest(token, 'POST', '/questions', { question: 'I am ana@example.com. When is check-in?' });
    const { tracesUrl } = (await test.staff<MonitoringReply>('GET', '/monitoring')).body;
    assert.equal(tracesUrl, `${receiver.settings.baseUrl}/project/project-1/traces/`);
    await test.close();

    const traceId = quiz.report.runId.replaceAll('-', '');
    const ofQuiz = receiver.spans.filter((span) => span.traceId === traceId);
    const root = ofQuiz.find((span) => span.name === 'write quiz');
    const steps = ofQuiz.filter((span) => span.parentSpanId === root?.spanId);
    assert.deepEqual(steps.map((span) => span.name).sort(), ['1 plan', '2 write', '3 inspect', '4 check', '5 fill', '6 freeze']);
    const write = steps.find((span) => span.name === '2 write');
    const calls = ofQuiz.filter((span) => span.parentSpanId === write?.spanId);
    assert.deepEqual(calls.map((span) => [span.name, valueOf(span, 'langfuse.observation.level')]), [
      ['fake:model-a', 'ERROR'],
      ['fake:model-b', ''],
    ]);
    assert.match(valueOf(calls[1], 'langfuse.observation.input'), /house_rules/);
    assert.match(valueOf(calls[1], 'langfuse.observation.usage_details'), /100/);

    const answer = receiver.spans.find((span) => span.name === 'answer question');
    assert.match(valueOf(answer, 'langfuse.observation.input'), /I am \[email\]/);
    assert.doesNotMatch(JSON.stringify(receiver.spans), /BOOK-SECRET|ana@example|test-key/);
    assert.deepEqual([...receiver.keys], [`Basic ${Buffer.from('pk-test:sk-test').toString('base64')}`]);
  });

  it('says at the step why a question was refused', async (t) => {
    const receiver = await startReceiver();
    const fake = await startFakeModels();
    const test = await startTestApp({ models: fake.models, langfuse: receiver.settings });
    t.after(async () => {
      await test.close().catch(() => undefined);
      await fake.close();
      await receiver.close();
    });
    let first = true;
    fake.behave((request, good) => {
      if (request.task !== 'write' || !first) return undefined;
      first = false;
      return { content: changeSlot(good(), 1, { question: 'What does it cost?', correct_answer_1: 'It costs $999 in total' }) };
    });
    await test.quizOf();
    await test.close();
    const inspect = receiver.spans.find((span) => span.name === '3 inspect');
    assert.match(valueOf(inspect, 'langfuse.observation.status_message'), /^1 rejected\. "What does it cost\?" .*\$999/);
  });

  for (const [name, baseUrl, reason] of [
    ['refuses the keys', null, /refused the keys with HTTP 401/],
    ['is not reachable', 'http://127.0.0.1:9', /cannot be reached/],
  ] as const) {
    it(`cannot stop a quiz when it ${name}`, async (t) => {
      const receiver = await startReceiver(401);
      const test = await startTestApp({ langfuse: { ...receiver.settings, ...(baseUrl ? { baseUrl } : {}) } });
      t.after(async () => {
        await test.close().catch(() => undefined);
        await receiver.close();
      });
      assert.equal((await test.quizOf()).questions.length, 6);
      const { alerts } = (await test.staff<MonitoringReply>('GET', '/monitoring')).body;
      assert.match(alerts.find(({ title }) => title === 'Langfuse gets no traces')?.advice ?? 'no alert', reason);
      const startedAt = performance.now();
      await test.close();
      assert.ok(performance.now() - startedAt < 5_000, 'closing does not wait forever');
    });
  }
});
