import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { seededRandom } from '../../src/agent/random.ts';
import { buildApp } from '../../src/app.ts';
import { loadConfig, type Config } from '../../src/config.ts';
import type { GuestSession, StaffQuiz } from '../../src/http/contracts.ts';
import { openDatabase, type Database } from '../../src/store/database.ts';
import { BUILDINGS, startRulesServer } from './house-rules.ts';

const STAFF_KEY = 'test-staff-key-with-enough-length';

export interface TestApp {
  app: FastifyInstance;
  db: Database;
  rules: Awaited<ReturnType<typeof startRulesServer>>;
  clock: { now: Date };
  staff: <T = unknown>(method: Method, path: string, body?: object) => Promise<Reply<T>>;
  guest: <T = GuestSession>(token: string, method: Method, path: string, body?: object) => Promise<Reply<T>>;
  invite: (guestRef: string, building?: string) => Promise<string>;
  quizOf: (building?: string) => Promise<StaffQuiz>;
  /** Plays an open attempt to the end. Decide per position if the answer is right, half or wrong. */
  play: (token: string, plan: (position: number) => 'right' | 'half' | 'wrong') => Promise<GuestSession>;
  close: () => Promise<void>;
}

type Method = 'GET' | 'POST' | 'PUT';
interface Reply<T> {
  status: number;
  body: T;
}

/** The real app with a real database in memory. Rules pages come from a local web server. */
export async function startTestApp(override: Partial<Config> = {}, db = openDatabase(':memory:')): Promise<TestApp> {
  const rules = await startRulesServer();
  const config: Config = {
    ...loadConfig({
      STAFF_API_KEY: STAFF_KEY,
      HOUSE_RULES: BUILDINGS.map((name) => `${name}=${rules.urlOf(name)}`).join(','),
      RULES_ALLOWED_HOSTS: rules.host,
      LOG_LEVEL: 'silent',
    }),
    ...override,
  };
  const clock = { now: new Date('2026-12-29T10:00:00Z') };
  const app = await buildApp({ config, db, now: () => clock.now, random: seededRandom(7) });

  const call = async <T>(token: string, method: Method, url: string, body?: object): Promise<Reply<T>> => {
    const reply = await app.inject({
      method,
      url,
      remoteAddress: addressOf(token),
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(body ? { payload: body } : {}),
    });
    return { status: reply.statusCode, body: reply.json() as T };
  };

  const test: TestApp = {
    app,
    db,
    rules,
    clock,
    staff: (method, path, body) => call(STAFF_KEY, method, `/v1/staff${path}`, body),
    guest: (token, method, path, body) => call(token, method, `/v1/guest${path}`, body),
    async invite(guestRef, building = 'harbor-lofts') {
      const { body } = await test.staff<{ url: string }>('POST', `/buildings/${building}/invitations`, { guestRef });
      return new URL(body.url).hash.slice(1);
    },
    async quizOf(building = 'harbor-lofts') {
      // An invitation makes sure that there is a quiz for the current page.
      await test.invite('BOOK-0000', building);
      return (await test.staff<StaffQuiz>('GET', `/buildings/${building}/quiz`)).body;
    },
    async play(token, plan) {
      let { body: session } = await test.guest(token, 'GET', '/session');
      const { attempt } = session;
      if (!attempt) throw new Error('Nothing to play');
      for (const question of attempt.questions) {
        const correct = correctIdsOf(db, question.id);
        const wrong = question.options.map((option) => option.id).filter((id) => !correct.includes(id));
        const grade = plan(question.position);
        const picks =
          grade === 'right' ? correct : grade === 'half' && correct.length === 2 ? [correct[0], wrong[0]] : wrong.slice(0, correct.length);
        const path = `/attempts/${attempt.id}/answers/${question.id}`;
        ({ body: session } = await test.guest(token, 'PUT', path, { pickedOptionIds: picks }));
      }
      return session;
    },
    async close() {
      await app.close();
      if (db.isOpen) db.close();
      await rules.close();
    },
  };
  return test;
}

/** Every caller has an own address, like guests at home. */
function addressOf(token: string): string {
  return `10.${[...createHash('sha256').update(token).digest().subarray(0, 3)].join('.')}`;
}

export function correctIdsOf(db: Database, questionId: string): string[] {
  const row = db.prepare('SELECT correct_option_ids AS ids FROM questions WHERE id = ?').get(questionId);
  return JSON.parse(row?.['ids'] as string) as string[];
}
