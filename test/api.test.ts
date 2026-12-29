import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { finalScore } from '../src/domain/scoring.ts';
import type {
  DemoBuilding,
  GuestLineReply,
  GuestSession,
  InvitationReply,
  MissedQuestionReply,
  ModelCallsReply,
  MonitoringReply,
  QuestionReply,
  RuleQuestionReply,
  RuleTopic,
  StaffAttempt,
  StaffGuest,
  StaffQuiz,
} from '../src/http/contracts.ts';
import type { ModelRef } from '../src/llm/client.ts';
import { correctIdsOf, startTestApp, type TestApp } from './helpers/app.ts';
import { changeSlot, startFakeModels } from './helpers/fake-models.ts';
import { BUILDINGS, readHouse, readPage } from './helpers/house-rules.ts';

interface ErrorBody {
  error: { code: string; message: string };
}

const attemptOf = (session: GuestSession) => {
  assert.ok(session.attempt, 'the guest has an attempt');
  return session.attempt;
};

describe('a guest takes the quiz', () => {
  let test: TestApp;
  before(async () => {
    test = await startTestApp();
  });
  after(() => test.close());

  for (const building of BUILDINGS) {
    it(`${building}: from the link to the result, without a code change`, async () => {
      const token = await test.invite('BOOK-1001', building);
      const before = await test.guest(token, 'GET', '/session');
      assert.equal(before.status, 200);
      assert.equal(before.body.attempt, null);

      const started = attemptOf((await test.guest(token, 'POST', '/attempts', {})).body);
      assert.equal(started.questions.length, 6);
      assert.ok(started.questions.some((question) => question.choose === 2));

      const grades = ['right', 'half', 'wrong', 'right', 'half', 'right'] as const;
      const done = attemptOf(await test.play(token, (position) => grades[position - 1] ?? 'right'));
      assert.ok(done.result);

      const quiz = await test.quizOf(building);
      const expected = finalScore(
        quiz.questions.map(({ position, weight, kind }) => {
          const grade = grades[position - 1];
          return { weight, score: grade === 'right' ? 4 : grade === 'half' && kind === 'multiple' ? 2 : 0 };
        }),
      );
      assert.equal(done.result.finalScore, expected);
      assert.equal(done.result.passed, expected >= 3);
      for (const item of done.result.review) {
        const page = readPage(building).replace(/\*\*/g, '').replace(/\s+/g, ' ');
        assert.ok(page.includes(item.rule.split('. ')[0] ?? '?'), 'the review quotes the page');
      }
    });
  }

  it('gets no hint about the right answers before the end', async () => {
    const token = await test.invite('BOOK-1002');
    await test.guest(token, 'POST', '/attempts', {});
    const session = (await test.guest(token, 'GET', '/session')).body;
    const { attempt } = session;
    assert.ok(attempt);
    const [first] = attempt.questions;
    assert.ok(first);
    const answered = await test.guest(token, 'PUT', `/attempts/${attempt.id}/answers/${first.id}`, { pickedOptionIds: ['a'] });
    for (const body of [session, answered.body]) {
      assert.doesNotMatch(JSON.stringify(body), /correct|score|weight|rule"|origin|kind/i);
    }
  });

  it('finds the same attempt after a reload, with the answers given so far', async () => {
    const token = await test.invite('BOOK-1003');
    const first = attemptOf((await test.guest(token, 'POST', '/attempts', {})).body);
    const question = first.questions[0];
    assert.ok(question);
    await test.guest(token, 'PUT', `/attempts/${first.id}/answers/${question.id}`, { pickedOptionIds: ['b'] });

    const reloaded = (await test.guest(token, 'GET', '/session')).body;
    const startedAgain = (await test.guest(token, 'POST', '/attempts', {})).body;
    for (const session of [reloaded, startedAgain]) {
      const attempt = attemptOf(session);
      assert.equal(attempt.id, first.id);
      assert.equal(session.attemptsUsed, 1);
      assert.deepEqual(attempt.questions.map(({ id, options }) => ({ id, options })), first.questions.map(({ id, options }) => ({ id, options })));
      assert.deepEqual(attempt.questions[0]?.pickedOptionIds, ['b']);
    }
  });

  it('opens one attempt when the start button is pressed twice at once', async () => {
    const token = await test.invite('BOOK-1004');
    const [one, two] = await Promise.all([
      test.guest(token, 'POST', '/attempts', {}),
      test.guest(token, 'POST', '/attempts', {}),
    ]);
    assert.equal(attemptOf(one.body).id, attemptOf(two.body).id);
  });

  it('cannot change an answer, but can send the same one again', async () => {
    const token = await test.invite('BOOK-1005');
    const attempt = attemptOf((await test.guest(token, 'POST', '/attempts', {})).body);
    const path = `/attempts/${attempt.id}/answers/${attempt.questions[0]?.id}`;
    assert.equal((await test.guest(token, 'PUT', path, { pickedOptionIds: ['a'] })).status, 200);
    assert.equal((await test.guest(token, 'PUT', path, { pickedOptionIds: ['a'] })).status, 200);
    const changed = await test.guest<ErrorBody>(token, 'PUT', path, { pickedOptionIds: ['c'] });
    assert.deepEqual([changed.status, changed.body.error.code], [409, 'already_answered']);
  });

  it('cannot tick more boxes than there are right answers', async () => {
    const token = await test.invite('BOOK-1006');
    const attempt = attemptOf((await test.guest(token, 'POST', '/attempts', {})).body);
    const question = attempt.questions.find(({ choose }) => choose === 2);
    const path = `/attempts/${attempt.id}/answers/${question?.id}`;
    const all = await test.guest<ErrorBody>(token, 'PUT', path, { pickedOptionIds: ['a', 'b', 'c', 'd'] });
    assert.deepEqual([all.status, all.body.error.code], [400, 'too_many_options']);
    for (const pickedOptionIds of [[], ['x'], 'a', [1]]) {
      assert.equal((await test.guest(token, 'PUT', path, { pickedOptionIds })).status, 400);
    }
    assert.equal(attemptOf((await test.guest(token, 'GET', '/session')).body).questions.filter((q) => q.pickedOptionIds).length, 0);
  });

  it('cannot see or answer the attempt of another guest', async () => {
    const owner = await test.invite('BOOK-1007');
    const other = await test.invite('BOOK-1008');
    const attempt = attemptOf((await test.guest(owner, 'POST', '/attempts', {})).body);
    const path = `/attempts/${attempt.id}/answers/${attempt.questions[0]?.id}`;
    assert.equal((await test.guest(other, 'PUT', path, { pickedOptionIds: ['a'] })).status, 404);
    assert.equal((await test.guest(other, 'POST', '/attempts', { retakeOf: attempt.id })).status, 404);
  });

  it('needs a valid link that has not expired', async () => {
    assert.equal((await test.guest('', 'GET', '/session')).status, 401);
    assert.equal((await test.guest('wrong-token', 'GET', '/session')).status, 401);
    const token = await test.invite('BOOK-1009');
    const start = test.clock.now;
    test.clock.now = new Date(start.getTime() + 31 * 24 * 60 * 60 * 1000);
    const late = await test.guest<ErrorBody>(token, 'GET', '/session');
    test.clock.now = start;
    assert.deepEqual([late.status, late.body.error.code], [410, 'link_expired']);
  });

  it('is limited per link, so guests who share the Wi-Fi of a building do not block each other', async () => {
    const start = async (token: string) => {
      const headers = { authorization: `Bearer ${token}` };
      return (await test.app.inject({ method: 'POST', url: '/v1/guest/attempts', headers, payload: {}, remoteAddress: '10.9.9.9' })).statusCode;
    };
    const busy = await test.invite('BOOK-1011');
    const calm = await test.invite('BOOK-1012');
    const statuses: number[] = [];
    for (let call = 0; call < 12; call += 1) statuses.push(await start(busy));
    assert.deepEqual([statuses.at(9), statuses.at(10)], [200, 429]);
    assert.equal(await start(calm), 200);
  });

  it('keeps the attempts when the front desk sends a new link, and the old link stops', async () => {
    const lost = await test.invite('BOOK-1010');
    const attempt = attemptOf((await test.guest(lost, 'POST', '/attempts', {})).body);
    const again = await test.staff<{ replacedEarlierLink: boolean; url: string }>('POST', '/buildings/harbor-lofts/invitations', {
      guestRef: 'BOOK-1010',
    });
    assert.equal(again.body.replacedEarlierLink, true);
    const fresh = new URL(again.body.url).hash.slice(1);
    assert.equal((await test.guest(lost, 'GET', '/session')).status, 401);
    assert.equal(attemptOf((await test.guest(fresh, 'GET', '/session')).body).id, attempt.id);
  });
});

describe('a retake', () => {
  let test: TestApp;
  before(async () => {
    test = await startTestApp({ maxAttempts: 3 });
  });
  after(() => test.close());

  const rulesIn = (attemptId: string): string[] =>
    test.db
      .prepare(
        `SELECT json_extract(rule.value, '$.key') AS key FROM attempts a
         JOIN questions q ON q.quiz_id = a.quiz_id, json_each(q.rules) rule WHERE a.id = ?`,
      )
      .all(attemptId)
      .map((row) => row['key'] as string);
  const rulesAnswered = (attemptId: string, right: boolean): string[] =>
    test.db
      .prepare(
        `SELECT json_extract(rule.value, '$.key') AS key FROM answers an
         JOIN questions q ON q.id = an.question_id, json_each(q.rules) rule
         WHERE an.attempt_id = ? AND (an.score = 4) = ?`,
      )
      .all(attemptId, right ? 1 : 0)
      .map((row) => row['key'] as string);

  it('never repeats a rule the guest knows, asks the missed ones again, and leaves the first attempt alone', async () => {
    // This quiz has rules that the default strategy would not pick, so the retake must choose them on purpose.
    await test.staff('POST', '/buildings/harbor-lofts/quiz', { strategy: 'by_section' });
    const token = await test.invite('BOOK-2001');
    await test.guest(token, 'POST', '/attempts', {});
    const failed = await test.play(token, (position) => (position <= 3 ? 'wrong' : 'right'));
    const first = attemptOf(failed);
    assert.equal(first.result?.passed, false);
    assert.equal(failed.canRetake, true);
    const stored = JSON.stringify((await test.staff('GET', `/attempts/${first.id}`)).body);

    const second = attemptOf((await test.guest(token, 'POST', '/attempts', { retakeOf: first.id })).body);
    assert.notEqual(second.id, first.id);
    assert.equal(second.number, 2);
    assert.equal(second.result, null);
    const asked = rulesIn(second.id);
    for (const known of rulesAnswered(first.id, true)) assert.ok(!asked.includes(known), 'a known rule came back');
    for (const missed of rulesAnswered(first.id, false)) assert.ok(asked.includes(missed), 'a missed rule was forgotten');

    await test.play(token, () => 'right');
    assert.equal(JSON.stringify((await test.staff('GET', `/attempts/${first.id}`)).body), stored);
  });

  it('is not possible after passing', async () => {
    const token = await test.invite('BOOK-2002');
    await test.guest(token, 'POST', '/attempts', {});
    const passed = await test.play(token, () => 'right');
    assert.equal(passed.canRetake, false);
    const attempt = attemptOf(passed);
    const refused = await test.guest<ErrorBody>(token, 'POST', '/attempts', { retakeOf: attempt.id });
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'retake_not_allowed']);
    const restart = await test.guest<ErrorBody>(token, 'POST', '/attempts', {});
    assert.deepEqual([restart.status, restart.body.error.code], [409, 'attempt_completed']);
  });

  it('stops after the allowed number of attempts', async () => {
    const token = await test.invite('BOOK-2003');
    await test.guest(token, 'POST', '/attempts', {});
    let session = await test.play(token, () => 'wrong');
    for (const number of [2, 3]) {
      const retake = await test.guest(token, 'POST', '/attempts', { retakeOf: attemptOf(session).id });
      assert.equal(attemptOf(retake.body).number, number);
      session = await test.play(token, () => 'wrong');
    }
    assert.equal(session.canRetake, false);
    assert.equal((await test.guest(token, 'POST', '/attempts', { retakeOf: attemptOf(session).id })).status, 409);
  });

  it('opens one new attempt when the button is pressed twice at once', async () => {
    const token = await test.invite('BOOK-2004');
    await test.guest(token, 'POST', '/attempts', {});
    const retakeOf = attemptOf(await test.play(token, () => 'wrong')).id;
    const both = await Promise.all([1, 2].map(() => test.guest(token, 'POST', '/attempts', { retakeOf })));
    assert.equal(new Set(both.map(({ body }) => attemptOf(body).id)).size, 1);
  });
});

describe('a finished attempt', () => {
  it('keeps its result when the pass score changes later', async (t) => {
    const strict = await startTestApp({ passScore: 3 });
    t.after(() => strict.close());
    const token = await strict.invite('BOOK-2101');
    await strict.guest(token, 'POST', '/attempts', {});
    const before = attemptOf(await strict.play(token, (position) => (position > 3 ? 'wrong' : 'right')));
    assert.deepEqual([before.result?.passed, before.result?.passScore, before.result?.maxScore], [false, 3, 4]);

    const relaxed = await startTestApp({ passScore: 1 }, strict.db);
    t.after(() => relaxed.close());
    const after = attemptOf((await relaxed.guest(token, 'GET', '/session')).body);
    assert.deepEqual(after.result, before.result);
  });
});

describe('the web pages', () => {
  it('answer, with every style, font and page they point to', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    const read = async (path: string): Promise<string> => {
      const { statusCode, body } = await test.app.inject(path);
      assert.equal(statusCode, 200, path);
      return body;
    };
    const texts = await Promise.all(['/', '/desk', '/monitor', '/quiz', '/assets/styles.css'].map(read));
    const targets = texts.flatMap((text) => [...text.matchAll(/(?:href="|src="|url\(')(\/[^"'#]*)/g)].map(([, path = '']) => path));
    // The scripts are not in the repository. "npm run build" makes them.
    const written = [...new Set(targets)].filter((path) => !path.endsWith('.js'));
    assert.ok(written.length >= 8, written.join(' '));
    for (const path of written) if (path !== '/docs') await read(path);
    assert.match(texts[0] ?? '', /step by step/);
  });
});

describe('a public demo', () => {
  const visit = async <T>(test: TestApp, path: string, payload?: object): Promise<{ status: number; body: T }> => {
    const reply = await test.app.inject({ method: payload ? 'POST' : 'GET', url: `/v1${path}`, ...(payload ? { payload } : {}) });
    return { status: reply.statusCode, body: reply.json() as T };
  };

  it('lets every visitor take the quiz without a key, and the front desk sees the test guest', async (t) => {
    const test = await startTestApp({ publicDemo: true });
    t.after(() => test.close());
    for (const building of BUILDINGS) {
      const { status, body: link } = await visit<InvitationReply>(test, `/demo/buildings/${building}/invitations`, { arrivesOn: '2026-12-30' });
      assert.equal(status, 201);
      const token = new URL(link.url).hash.slice(1);
      await test.guest(token, 'POST', '/attempts', {});
      assert.equal(attemptOf(await test.play(token, () => 'right')).result?.passed, true);

      const { body: arrivals } = await test.staff<GuestLineReply[]>('GET', `/buildings/${building}/guests?arrivesOn=2026-12-30`);
      assert.deepEqual(arrivals.map(({ guestRef, status }) => [guestRef, status]), [[link.guestRef, 'passed']]);
      assert.match(link.guestRef, /^TRY-/);
    }
    const { body: listed } = await visit<DemoBuilding[]>(test, '/demo/buildings');
    assert.deepEqual(listed.map(({ id }) => id).sort(), [...BUILDINGS].sort());
    assert.ok(listed.every(({ name, ...rest }) => name && Object.keys(rest).join() === 'id'), 'a name and an ID, nothing else');

    assert.equal((await visit(test, '/demo/buildings/no-such-house/invitations', {})).status, 404);
    assert.equal((await visit(test, '/staff/buildings')).status, 401, 'the staff pages still need the key');
    const more = await Promise.all(
      Array.from({ length: 20 }, () => visit<InvitationReply>(test, '/demo/buildings/harbor-lofts/invitations', {})),
    );
    const opened = more.filter(({ status }) => status === 201).map(({ body }) => body.guestRef);
    assert.equal(new Set(opened).size, opened.length, 'every visitor is a guest of their own');
    assert.ok(more.some(({ status }) => status === 429), 'one address cannot fill the list of arrivals');
  });

  it('exists only when somebody turns it on', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    assert.deepEqual(await visit(test, '/demo/buildings'), { status: 200, body: [] });
    assert.equal((await visit(test, '/demo/buildings/harbor-lofts/invitations', {})).status, 404);
  });
});

describe('the front desk', () => {
  let test: TestApp;
  before(async () => {
    test = await startTestApp();
  });
  after(() => test.close());

  it('needs the staff key for every staff address', async () => {
    const building = '/buildings/harbor-lofts';
    const views = ['quiz', 'guests', 'guests/BOOK-1', 'questions', 'rules', 'most-missed'].map((view) => `${building}/${view}`);
    const paths = ['/buildings', ...views, '/model-calls', '/monitoring'];
    for (const path of paths) {
      for (const authorization of [undefined, 'Bearer wrong', 'Basic abc']) {
        const reply = await test.app.inject({ url: `/v1/staff${path}`, headers: authorization ? { authorization } : {} });
        assert.equal(reply.statusCode, 401, path);
      }
    }
    const guestToken = await test.invite('BOOK-3000');
    const reply = await test.app.inject({ url: '/v1/staff/buildings', headers: { authorization: `Bearer ${guestToken}` } });
    assert.equal(reply.statusCode, 401, 'a guest link is not a staff key');
  });

  it('sees one line per guest, with the rules to go over', async () => {
    await test.invite('BOOK-3001');
    const started = await test.invite('BOOK-3002');
    await test.guest(started, 'POST', '/attempts', {});
    const failed = await test.invite('BOOK-3003');
    await test.guest(failed, 'POST', '/attempts', {});
    await test.play(failed, (position) => (position === 6 ? 'right' : 'wrong'));
    const passed = await test.invite('BOOK-3004');
    await test.guest(passed, 'POST', '/attempts', {});
    await test.play(passed, (position) => (position === 1 ? 'half' : 'right'));

    const { body: lines } = await test.staff<GuestLineReply[]>('GET', '/buildings/harbor-lofts/guests');
    const line = (ref: string) => lines.find((item) => item.guestRef === ref);
    assert.equal(line('BOOK-3001')?.status, 'not_started');
    assert.equal(line('BOOK-3002')?.status, 'in_progress');
    assert.equal(line('BOOK-3003')?.status, 'go_over_rules');
    assert.ok((line('BOOK-3003')?.goOver.length ?? 0) >= 5);
    assert.equal(line('BOOK-3004')?.status, 'passed');
    assert.ok((line('BOOK-3004')?.goOver.length ?? 0) >= 1, 'a passed guest can still have a rule to go over');
  });

  it('stops listing a rule once the guest gets it right in a retake', async () => {
    const token = await test.invite('BOOK-3005');
    await test.guest(token, 'POST', '/attempts', {});
    const first = attemptOf(await test.play(token, () => 'wrong'));
    await test.guest(token, 'POST', '/attempts', { retakeOf: first.id });
    await test.play(token, () => 'right');
    const { body } = await test.staff<GuestLineReply[]>('GET', '/buildings/harbor-lofts/guests');
    const line = body.find((item) => item.guestRef === 'BOOK-3005');
    assert.equal(line?.status, 'passed');
    assert.equal(line?.attempts, 2);
    const askedTwice = await test.staff<StaffAttempt>('GET', `/attempts/${line?.lastAttemptId}`);
    assert.equal(askedTwice.body.missed.length, 0);
  });

  it('reads per attempt which questions cost most', async () => {
    const token = await test.invite('BOOK-3006');
    await test.guest(token, 'POST', '/attempts', {});
    const { id } = attemptOf(await test.play(token, (position) => (position % 2 ? 'wrong' : 'right')));
    const { body } = await test.staff<StaffAttempt>('GET', `/attempts/${id}`);
    assert.deepEqual(body.missed.map((question) => question.position), [5, 3, 1], 'later questions weigh more');
    assert.deepEqual(body.answers.map((answer) => answer.weight), [1, 1.1, 1.21, 1.331, 1.4641, 1.61051]);

    const view = test.db.prepare('SELECT * FROM missed_questions WHERE attempt_id = ?').all(id);
    assert.deepEqual(view.map((row) => row['question_id']), body.missed.map((question) => question.questionId));
  });

  it('opens one guest: every answer as text, what is right, and the rule', async () => {
    const token = await test.invite('BOOK-3010');
    await test.guest(token, 'POST', '/attempts', {});
    await test.play(token, (position) => (position === 1 ? 'half' : position === 5 ? 'wrong' : 'right'));
    const { body } = await test.staff<StaffGuest>('GET', '/buildings/harbor-lofts/guests/BOOK-3010');
    assert.deepEqual([body.guest.right, body.guest.asked, body.attempts.length], [4, 6, 1]);
    const answers = body.attempts[0]?.answers ?? [];
    assert.deepEqual(answers.map((answer) => answer.score), [2, 4, 4, 4, 0, 4]);
    const wrong = answers[4];
    assert.ok(wrong && readPage('harbor-lofts').replace(/\*\*/g, '').replace(/\s+/g, ' ').includes(wrong.rule));
    assert.notDeepEqual(wrong.picked, wrong.correct);
    assert.ok([...wrong.picked, ...wrong.correct].every((text) => text.length > 1), 'texts, not option IDs');
    assert.ok(wrong.rule.includes(body.guest.goOver[0]?.rule ?? 'none'), 'the costliest mistake comes first');
    assert.ok(body.guest.goOver.length > 1, 'and the half right answer after it');

    assert.equal((await test.staff('GET', '/buildings/harbor-lofts/guests/BOOK-9999')).status, 404);
    assert.equal((await test.staff('GET', '/buildings/pine-court/guests/BOOK-3010')).status, 404, 'another building');
  });

  it('notes that the rules were explained, once, and can take it back', async () => {
    await test.invite('BOOK-3011');
    const path = '/buildings/harbor-lofts/guests/BOOK-3011/explained';
    const set = async (explained: boolean) => (await test.staff<GuestLineReply>('PUT', path, { explained })).body.explainedAt;
    const first = await set(true);
    assert.equal(first, test.clock.now.toISOString());
    const start = test.clock.now;
    test.clock.now = new Date(start.getTime() + 60_000);
    assert.equal(await set(true), first, 'the second click keeps the first time');
    test.clock.now = start;
    assert.equal(await set(false), null);
    assert.equal((await test.staff('PUT', path.replace('3011', '9999'), { explained: true })).status, 404);
  });

  it('lists who arrives on a day, and keeps the day when the link is sent again', async () => {
    const invite = (guestRef: string, arrivesOn?: string) =>
      test.staff('POST', '/buildings/pine-court/invitations', { guestRef, ...(arrivesOn ? { arrivesOn } : {}) });
    const arriving = async (day: string) =>
      (await test.staff<GuestLineReply[]>('GET', `/buildings/pine-court/guests?arrivesOn=${day}`)).body.map((guest) => guest.guestRef);
    await invite('BOOK-3012', '2026-12-30');
    await invite('BOOK-3013', '2026-12-31');
    await invite('BOOK-3014');
    await invite('BOOK-3012');
    assert.deepEqual(await arriving('2026-12-30'), ['BOOK-3012']);
    await invite('BOOK-3012', '2026-12-31');
    assert.deepEqual((await arriving('2026-12-31')).sort(), ['BOOK-3012', 'BOOK-3013']);
    assert.equal((await test.staff<GuestLineReply[]>('GET', '/buildings/pine-court/guests')).body.length, 3);
    for (const day of ['30.12.2026', '2026-02-31', 'today']) assert.equal((await invite('BOOK-3015', day)).status, 400, day);
  });

  it('refuses a name or an email as guest reference', async () => {
    for (const guestRef of ['ana@example.com', 'Ana Perez', '+57 300 000 0000', '']) {
      assert.equal((await test.staff('POST', '/buildings/harbor-lofts/invitations', { guestRef })).status, 400, guestRef);
    }
  });
});

describe('questions about the rules', () => {
  it('are open to a guest after the quiz, not before and not during it', async (t) => {
    const fake = await startFakeModels();
    const test = await startTestApp({ models: fake.models });
    t.after(async () => {
      await test.close();
      await fake.close();
    });
    const token = await test.invite('BOOK-8001');
    const ask = (question: string) => test.guest<QuestionReply & ErrorBody>(token, 'POST', '/questions', { question });
    const topics = () => test.guest<RuleTopic[] & ErrorBody>(token, 'GET', '/rules');
    const refused = async () => {
      for (const { status, body } of [await ask('When is check-in?'), await topics()]) {
        assert.deepEqual([status, body.error.code], [409, 'quiz_not_finished']);
      }
    };
    await refused();
    await test.guest(token, 'POST', '/attempts', {});
    await refused();
    await test.play(token, () => 'wrong');

    const { status, body } = await ask('When is check-in? I am ana@example.com');
    assert.deepEqual([status, body.outcome], [200, 'answered']);
    assert.deepEqual(body.rules, [{ section: 'Check-in and check-out', text: 'Check-in opens at 4:00 PM.' }]);
    assert.deepEqual(Object.keys(body).sort(), ['outcome', 'rules', 'text']);
    for (const question of ['', 'a', 'x'.repeat(301)]) assert.equal((await ask(question)).status, 400);
    assert.equal((await topics()).status, 200);

    // Kept for operations, without the email and without the guest.
    const stored = JSON.stringify(test.db.prepare('SELECT * FROM rule_questions').all());
    assert.match(stored, /I am \[email\]/);
    assert.doesNotMatch(stored, /ana@|BOOK-8001/);

    // A retake is a quiz too.
    await test.guest(token, 'POST', '/attempts', { retakeOf: attemptOf((await test.guest(token, 'GET', '/session')).body).id });
    await refused();
  });

  it('are limited per guest, so nobody can run up the model bill', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    const token = await test.invite('BOOK-8002');
    await test.guest(token, 'POST', '/attempts', {});
    await test.play(token, () => 'right');
    const statuses: number[] = [];
    for (let call = 0; call < 11; call += 1) statuses.push((await test.guest(token, 'POST', '/questions', { question: 'Is there a pool?' })).status);
    assert.deepEqual([statuses.at(0), statuses.at(9), statuses.at(10)], [200, 200, 429]);
  });

  it('without an answer show operations what is missing on the page', async (t) => {
    const fake = await startFakeModels();
    const test = await startTestApp({ models: fake.models });
    t.after(async () => {
      await test.close();
      await fake.close();
    });
    const path = '/buildings/harbor-lofts/questions';
    await test.staff('POST', path, { question: 'When is check-in?' });
    fake.behave(() => ({ content: '{"rule_ids": [], "answer": ""}' }));
    const { body } = await test.staff<RuleQuestionReply>('POST', path, { question: 'Is there a baby bed?' });
    assert.equal(body.outcome, 'not_on_the_page');
    const missing = await test.staff<RuleQuestionReply[]>('GET', `${path}?outcome=not_on_the_page`);
    assert.deepEqual(missing.body.map(({ question, askedBy }) => [question, askedBy]), [['Is there a baby bed?', 'staff']]);
    assert.equal((await test.staff<RuleQuestionReply[]>('GET', path)).body.length, 2);
  });
});

describe('all rules by topic', () => {
  for (const building of BUILDINGS) {
    it(`${building}: every heading with every rule of the page, word for word`, async (t) => {
      const test = await startTestApp();
      t.after(() => test.close());
      const { body: topics } = await test.staff<RuleTopic[]>('GET', `/buildings/${building}/rules`);
      const headings = [...readPage(building).matchAll(/^## (.+)$/gm)].map(([, heading]) => heading);
      assert.deepEqual(topics.map(({ topic }) => topic), headings);
      assert.deepEqual(topics.flatMap(({ rules }) => rules), readHouse(building).rules.map((rule) => rule.text));
    });
  }
});

describe('monitoring', () => {
  it('counts what the agent did, and never names a guest', async (t) => {
    const fake = await startFakeModels();
    const test = await startTestApp({ models: fake.models });
    t.after(async () => {
      await test.close();
      await fake.close();
    });
    // First quiz: one question is wrong at the first try. Second quiz: every model is down.
    fake.behave((request, good) =>
      request.task === 'write' && !request.user.includes('<rejected>')
        ? { content: changeSlot(good(), 6, { correct_answer_1: 'Two complaints cost $99' }) }
        : undefined,
    );
    const token = await test.invite('BOOK-9001', 'harbor-lofts');
    await test.guest(token, 'POST', '/attempts', {});
    await test.play(token, (position) => (position > 4 ? 'wrong' : 'right'));
    fake.behave(() => ({ status: 503 }));
    await test.invite('BOOK-9002', 'pine-court');

    const { body } = await test.staff<MonitoringReply>('GET', '/monitoring?days=7');
    assert.deepEqual(body.questions, {
      fromModel: 6,
      fromTemplate: 6,
      firstTry: { checked: 6, accepted: 5 },
      rejections: [{ reason: 'invented_number', times: 1 }],
    });
    assert.equal(body.perDay.length, 7);
    assert.deepEqual(body.perDay.at(-1), { day: '2026-12-29', fromModel: 6, fromTemplate: 6 });
    assert.deepEqual(body.models.map(({ model, calls, failures }) => [model, calls, failures]), [
      ['fake:model-a', 3, [{ outcome: 'http_error', times: 1 }]],
      ['fake:model-b', 3, [{ outcome: 'http_error', times: 1 }]],
    ]);
    assert.deepEqual(body.runs.map((run) => [run.building, run.fromModel, run.rejected, run.tokens]), [
      ['Pine Court Residences', 0, 0, 0],
      ['Harbor Lofts', 6, 1, 600],
    ]);
    const [harbor] = body.buildings;
    assert.deepEqual([harbor?.links, harbor?.finished, harbor?.passed, harbor?.toExplain, harbor?.explained], [1, 1, 0, 1, 0]);
    assert.deepEqual(body.alerts.map((alert) => alert.title), ['Pine Court Residences: guests get template questions']);
    assert.doesNotMatch(JSON.stringify(body), /BOOK-|test-key/);

    // A provider that refuses the key: the quiz is complete, and the dashboard says why one model stays out.
    fake.behave((request, good) => (request.model === 'model-b' ? { status: 401 } : { content: good() }));
    await test.staff('POST', '/buildings/pine-court/quiz', {});
    const later = (await test.staff<MonitoringReply>('GET', '/monitoring?days=7')).body;
    assert.ok(later.models.find(({ model }) => model === 'fake:model-b')?.failures.some(({ outcome }) => outcome === 'refused'));
    assert.ok(later.alerts.some(({ title }) => title === 'fake refuses the key'), JSON.stringify(later.alerts));
  });

  it('looks only at the days asked for, but alerts look at now', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    await test.invite('BOOK-9003');
    test.clock.now = new Date(test.clock.now.getTime() + 10 * 24 * 60 * 60 * 1000);
    test.rules.pages.delete('harbor-lofts');
    await test.invite('BOOK-9004');
    const read = async (days: number) => (await test.staff<MonitoringReply>('GET', `/monitoring?days=${days}`)).body;
    assert.deepEqual([(await read(7)).questions.fromTemplate, (await read(30)).questions.fromTemplate], [0, 6]);
    assert.match((await read(7)).alerts[0]?.title ?? '', /Harbor Lofts: the rules page cannot be read/);

    test.rules.pages.set('harbor-lofts', { body: readPage('harbor-lofts') });
    await test.staff('POST', '/buildings/harbor-lofts/quiz', {});
    assert.ok(!(await read(7)).alerts.some((alert) => /cannot be read/.test(alert.title)), 'the page is back');
    for (const days of [0, 91, 'x']) assert.equal((await test.staff('GET', `/monitoring?days=${days}`)).status, 400);
  });
});

describe('the quiz of a building', () => {
  it('is only read by GET, and written by the first invitation', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    const count = () => test.db.prepare('SELECT count(*) AS n FROM quizzes').get()?.['n'];
    assert.equal((await test.staff('GET', '/buildings/harbor-lofts/quiz')).status, 404);
    assert.equal(count(), 0);
    await test.invite('BOOK-7001');
    await test.invite('BOOK-7002');
    assert.equal((await test.staff('GET', '/buildings/harbor-lofts/quiz')).status, 200);
    assert.equal(count(), 1, 'all guests share it');
  });

  it('from before there was a model key is replaced when there is one, but only once', async (t) => {
    const fake = await startFakeModels();
    const models: ModelRef[] = [];
    const test = await startTestApp({ models });
    t.after(async () => {
      await test.close();
      await fake.close();
    });
    assert.equal((await test.quizOf()).origin, 'template');
    models.push(...fake.models);
    assert.equal((await test.quizOf()).origin, 'model');

    // The models are down: the quiz comes from templates, and the app does not try again and again.
    fake.behave(() => ({ status: 500 }));
    const fallback = await test.quizOf('pine-court');
    assert.equal(fallback.origin, 'template');
    const calls = fake.requests.length;
    assert.equal((await test.quizOf('pine-court')).id, fallback.id);
    assert.equal(fake.requests.length, calls);
  });

  it('keeps a record of every model call, without prompts and keys', async (t) => {
    const fake = await startFakeModels();
    const test = await startTestApp({ models: fake.models });
    t.after(async () => {
      await test.close();
      await fake.close();
    });
    fake.behave((request) => (request.model === 'model-a' && request.task === 'write' ? { status: 429 } : undefined));
    await test.quizOf();
    const { body } = await test.staff<ModelCallsReply>('GET', '/model-calls');
    assert.deepEqual(body.recent.map(({ purpose, model, outcome }) => [purpose, model, outcome]).reverse(), [
      ['write', 'model-a', 'rate_limited'],
      ['write', 'model-b', 'ok'],
      ['check', 'model-a', 'ok'],
    ]);
    assert.equal(new Set(body.recent.map((call) => call.runId)).size, 1);
    assert.deepEqual(body.models.find(({ model }) => model === 'model-a')?.failures, 1);
    assert.doesNotMatch(JSON.stringify(body), /test-key|house_rules/);
  });
});

describe('most missed questions', () => {
  it('ranks by miss rate, names the common wrong answer, and ignores retakes', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    const quiz = await test.quizOf();
    // Ten guests. Everyone misses question 6, half miss question 4, nobody misses the others.
    for (let guest = 0; guest < 10; guest += 1) {
      const token = await test.invite(`BOOK-40${guest}`);
      await test.guest(token, 'POST', '/attempts', {});
      const session = await test.play(token, (position) => (position === 6 || (position === 4 && guest % 2) ? 'wrong' : 'right'));
      if (session.canRetake) {
        await test.guest(token, 'POST', '/attempts', { retakeOf: attemptOf(session).id });
        await test.play(token, () => 'wrong');
      }
    }
    const { body } = await test.staff<MissedQuestionReply[]>('GET', '/buildings/harbor-lofts/most-missed');
    const questionAt = (position: number) => quiz.questions.find((question) => question.position === position);
    assert.deepEqual(body.map((item) => item.questionId), [questionAt(6)?.id, questionAt(4)?.id]);
    assert.deepEqual(body.map(({ timesAsked, timesMissed, missRate }) => ({ timesAsked, timesMissed, missRate })), [
      { timesAsked: 10, timesMissed: 10, missRate: 1 },
      { timesAsked: 10, timesMissed: 5, missRate: 0.5 },
    ]);
    const worst = questionAt(6);
    const wrongTexts = worst?.options.filter((option) => !worst.correctOptionIds.includes(option.id)).map((option) => option.text);
    assert.ok(wrongTexts?.includes(body[0]?.mostPickedWrongAnswer?.text ?? '?'));
    assert.equal(body[0]?.mostPickedWrongAnswer?.picks, 10);

    // A new quiz by past mistakes asks about the rule everyone missed.
    const { body: next } = await test.staff<StaffQuiz>('POST', '/buildings/harbor-lofts/quiz', { strategy: 'by_past_mistakes' });
    const keys = next.questions.flatMap((question) => question.rules.map((rule) => rule.key));
    assert.ok(worst?.rules.every((rule) => keys.includes(rule.key)));
  });
});

describe('the rules page', () => {
  let test: TestApp;
  before(async () => {
    test = await startTestApp();
  });
  after(() => test.close());
  const wait = (minutes: number) => {
    test.clock.now = new Date(test.clock.now.getTime() + minutes * 60_000);
  };

  it('changes: new guests get a new quiz, a started guest keeps the old one', async () => {
    const early = await test.invite('BOOK-5001');
    const attempt = attemptOf((await test.guest(early, 'POST', '/attempts', {})).body);
    const before = await test.quizOf();

    test.rules.pages.set('harbor-lofts', { body: readPage('harbor-lofts').replace('$18 per night', '$22 per night') });
    wait(10);
    const after = await test.quizOf();
    assert.notEqual(after.id, before.id);
    assert.match(JSON.stringify(after.questions), /\$22 per night/);
    assert.doesNotMatch(JSON.stringify(after.questions.map((question) => question.rules)), /\$18/);

    const same = attemptOf((await test.guest(early, 'GET', '/session')).body);
    assert.deepEqual(same.questions, attempt.questions);
  });

  it('is down: guests go on with the last version we read', async () => {
    const before = await test.quizOf('pine-court');
    test.rules.pages.delete('pine-court');
    wait(10);
    const token = await test.invite('BOOK-5002', 'pine-court');
    assert.equal(attemptOf((await test.guest(token, 'POST', '/attempts', {})).body).questions.length, 6);
    assert.equal((await test.quizOf('pine-court')).id, before.id);
  });

  it('was never readable: a clear error, no quiz', async () => {
    await test.staff('PUT', '/buildings/new-house', { rulesUrl: test.rules.urlOf('missing') });
    const reply = await test.staff<ErrorBody>('POST', '/buildings/new-house/invitations', { guestRef: 'BOOK-5003' });
    assert.deepEqual([reply.status, reply.body.error.code], [502, 'rules_unavailable']);
    assert.match(reply.body.error.message, /HTTP 404/);
  });

  it('can be added for a new building while the app runs', async () => {
    test.rules.pages.set('third', { body: readPage('pine-court').replace('Pine Court Residences', 'Hill House') });
    assert.equal((await test.staff('PUT', '/buildings/hill-house', { rulesUrl: test.rules.urlOf('third') })).status, 200);
    const token = await test.invite('BOOK-5004', 'hill-house');
    assert.equal((await test.guest(token, 'GET', '/session')).body.buildingName, 'Hill House');
  });

  it('too short for a quiz: a clear error', async () => {
    test.rules.pages.set('tiny', { body: '# Tiny\n## Rules\n- No pets.\n' });
    await test.staff('PUT', '/buildings/tiny', { rulesUrl: test.rules.urlOf('tiny') });
    const reply = await test.staff<ErrorBody>('POST', '/buildings/tiny/invitations', { guestRef: 'BOOK-5005' });
    assert.deepEqual([reply.status, reply.body.error.code], [422, 'not_enough_rules']);
  });

  it('must be on an allowed host', async () => {
    for (const rulesUrl of ['http://169.254.169.254/latest/meta-data', 'https://evil.example/rules.md', 'file:///etc/passwd']) {
      const reply = await test.staff<ErrorBody>('PUT', '/buildings/bad', { rulesUrl });
      assert.equal(reply.status, 400, rulesUrl);
    }
  });

  it('gets a new quiz on request: new guests get it, a started guest keeps the old one', async () => {
    const token = await test.invite('BOOK-5006');
    const started = attemptOf((await test.guest(token, 'POST', '/attempts', {})).body);
    const { status, body } = await test.staff<StaffQuiz>('POST', '/buildings/harbor-lofts/quiz', { strategy: 'by_section' });
    assert.deepEqual([status, body.strategy], [201, 'by_section']);
    assert.equal((await test.quizOf()).id, body.id);
    assert.deepEqual(attemptOf((await test.guest(token, 'GET', '/session')).body).questions, started.questions);
  });
});

describe('what never changes', () => {
  it('is protected by the database itself', async (t) => {
    const test = await startTestApp();
    t.after(() => test.close());
    const token = await test.invite('BOOK-6001');
    await test.guest(token, 'POST', '/attempts', {});
    const open = attemptOf((await test.guest(token, 'GET', '/session')).body);
    const [first] = open.questions;
    assert.ok(first);
    await test.guest(token, 'PUT', `/attempts/${open.id}/answers/${first.id}`, { pickedOptionIds: correctIdsOf(test.db, first.id) });

    const forbidden = (sql: string) => assert.throws(() => test.db.exec(sql), /never|closed|no new questions/, sql);
    for (const column of ["prompt = 'x'", "options = '[1,2,3,4]'", `correct_option_ids = '["a"]'`, 'weight = 9']) {
      forbidden(`UPDATE questions SET ${column}`);
    }
    forbidden('DELETE FROM questions');
    forbidden('UPDATE answers SET score = 4');
    forbidden('DELETE FROM answers');
    forbidden("UPDATE attempts SET quiz_id = 'other'");
    forbidden("UPDATE quizzes SET origin = 'model'");
    forbidden("UPDATE rules_snapshots SET markdown = ''");
    forbidden(
      `INSERT INTO questions SELECT 'new', quiz_id, 8, 2, kind, prompt, options, correct_option_ids, section, rules, origin FROM questions LIMIT 1`,
    );

    await test.play(token, () => 'right').catch(() => undefined);
    const done = attemptOf((await test.guest(token, 'GET', '/session')).body);
    assert.ok(done.result);
    forbidden('UPDATE attempts SET final_score = 4');
    forbidden('DELETE FROM attempts');
    forbidden(`INSERT INTO answers VALUES ('${done.id}', '${first.id}', '["a"]', 4, 'now')`);
  });
});
