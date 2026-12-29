import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alertsFor, type AgentState } from '../src/domain/alerts.ts';

type Call = AgentState['lastCalls'][number];
const call = (outcome: string, change: Partial<Call> = {}): Call => ({ provider: 'groq', model: 'gpt-oss-120b', outcome, httpStatus: 200, ...change });

const healthy: AgentState = {
  hasModels: true,
  quizzes: [{ building: 'Hill House', origin: 'model', independentCheck: true, seconds: 8 }],
  pagesDown: [],
  lastCalls: Array.from({ length: 20 }, () => call('ok')),
  firstTry: { checked: 60, accepted: 50 },
  timeLimitSeconds: 40,
  langfuseProblem: null,
};
const quiz = (change: Partial<AgentState['quizzes'][number]>): Partial<AgentState> => ({ quizzes: [{ ...healthy.quizzes[0]!, ...change }] });
const calls = (...first: Array<string | Call>) => ({
  lastCalls: [...first.map((one) => (typeof one === 'string' ? call(one, { httpStatus: null }) : one)), ...healthy.lastCalls].slice(0, 20),
});
const alerts = (change: Partial<AgentState> = {}): string[] => alertsFor({ ...healthy, ...change }).map(({ level, title }) => `${level}: ${title}`);

describe('alerts', () => {
  it('stay quiet when all is well, and at the start when there is no data', () => {
    assert.deepEqual(alerts(), []);
    assert.deepEqual(alerts({ quizzes: [], lastCalls: [], firstTry: { checked: 0, accepted: 0 } }), []);
  });

  it('say when guests get template questions although there are models', () => {
    assert.deepEqual(alerts(quiz({ origin: 'template' })), ['act: Hill House: guests get template questions']);
    assert.deepEqual(alerts({ ...quiz({ origin: 'template' }), hasModels: false }), ['watch: No AI key is set']);
  });

  it('say when a rules page is down, and which version guests get', () => {
    const [alert] = alertsFor({ ...healthy, pagesDown: [{ building: 'Hill House', reason: 'HTTP 404', readAt: '2026-12-28T10:00:00Z' }] });
    assert.deepEqual([alert?.level, alert?.advice], ['act', 'HTTP 404. Guests get the version we read on 2026-12-28.']);
    const [never] = alertsFor({ ...healthy, pagesDown: [{ building: 'Hill House', reason: 'HTTP 404', readAt: null }] });
    assert.match(never?.advice ?? '', /No quiz link can be created/);
  });

  it('tell single failures from an outage', () => {
    assert.deepEqual(alerts(calls('timeout', 'ok', 'timeout', 'rate_limited', 'timeout')), []);
    assert.deepEqual(alerts(calls('timeout', 'ok', 'timeout', 'timeout', 'timeout', 'timeout')), ['watch: 5 of the last 20 AI calls failed']);
    assert.deepEqual(alerts(calls('timeout', 'timeout', 'timeout', 'timeout', 'timeout')), ['act: No AI model is answering']);

    // The first live run: the key of one provider was refused five times, and the next model did the work.
    const cohere = (httpStatus: number, outcome = 'http_error') => call(outcome, { provider: 'cohere', model: 'command-a-03-2025', httpStatus });
    const refused = calls(...Array.from({ length: 5 }, () => [call('ok'), cohere(401)]).flat());
    assert.deepEqual(alerts(refused), ['watch: Cohere refuses the key'], 'one alert with the reason, and not a second one about five failures');
    assert.match(alertsFor({ ...healthy, ...refused })[0]?.advice ?? '', /HTTP 401.*COHERE_API_KEY/);
    assert.deepEqual(alerts(calls(cohere(404))), ['watch: Cohere refuses our calls']);
    assert.deepEqual(alerts(calls(cohere(200, 'ok'), cohere(401))), [], 'the key works again');
    assert.deepEqual(alerts(calls(cohere(503))), [], 'an error on its side can end by itself');
  });

  it('warn when a model checked its own work, when it was slow, and when most questions fail', () => {
    assert.deepEqual(alerts(quiz({ independentCheck: false })), ['watch: Hill House: no second opinion']);
    assert.deepEqual(alerts(quiz({ seconds: 31 })), ['watch: Hill House: the last quiz took 31 seconds']);
    assert.deepEqual(alerts({ firstTry: { checked: 30, accepted: 14 } }), ['watch: The checks reject many questions']);
    assert.deepEqual(alerts({ firstTry: { checked: 6, accepted: 1 } }), [], 'six questions are too few to judge');
  });

  it('say why Langfuse gets no traces, and which address the US region needs', () => {
    const [alert] = alertsFor({ ...healthy, langfuseProblem: 'https://cloud.langfuse.com refused the keys with HTTP 401' });
    assert.deepEqual([alert?.level, alert?.title], ['watch', 'Langfuse gets no traces']);
    assert.match(alert?.advice ?? '', /HTTP 401.*us\.cloud\.langfuse\.com/);
  });

  it('put what is urgent first', () => {
    assert.deepEqual(alerts({ ...quiz({ origin: 'template', seconds: 40 }) }).map((alert) => alert.split(':')[0]), ['act', 'watch']);
  });
});
