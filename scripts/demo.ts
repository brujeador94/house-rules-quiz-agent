import { seededRandom } from '../src/agent/random.ts';
import { loadConfig } from '../src/config.ts';
import type { BuildingReply, GuestLineReply, GuestSession, InvitationReply, StaffQuiz } from '../src/http/contracts.ts';

/**
 * Sends made-up guests through the REST API of the running app, so the pages have something to show.
 * It uses the same calls as the web pages. Every guest reference starts with DEMO.
 *
 *   npm start          in one terminal
 *   npm run demo       in another
 */
const GUESTS_PER_BUILDING = 12;
const QUESTIONS = ['Can my friends stay until 11 PM?', 'Is there a baby bed?', 'Where do I throw my empty bottles?'];
const { staffApiKey, port, publicUrl } = loadConfig(process.env);
const address = `http://localhost:${port}`;
const random = seededRandom(2026);
const run = Date.now().toString(36).slice(-4).toUpperCase();
const inDays = (days: number): string => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function call<T>(token: string, method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`${address}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

for (const building of await call<BuildingReply[]>(staffApiKey, 'GET', '/v1/staff/buildings')) {
  const path = `/v1/staff/buildings/${building.id}`;
  const invite = (number: number): Promise<InvitationReply> =>
    call(staffApiKey, 'POST', `${path}/invitations`, {
      guestRef: `DEMO-${run}-${String(number).padStart(2, '0')}`,
      arrivesOn: inDays(number % 3),
    });
  // The first link makes sure that there is a quiz.
  const first = await invite(1);
  const quiz = await call<StaffQuiz>(staffApiKey, 'GET', `${path}/quiz`);
  // Some rules are harder than others: each question gets its own chance of a wrong answer.
  const chanceToMiss = new Map(quiz.questions.map((question) => [question.id, 0.05 + random() * 0.6]));
  let passed = 0;

  for (let number = 1; number <= GUESTS_PER_BUILDING; number += 1) {
    const { url, guestRef } = number === 1 ? first : await invite(number);
    // Not everybody opens the link.
    if (number % 6 === 0) continue;
    const token = new URL(url).hash.slice(1);
    let session = await call<GuestSession>(token, 'POST', '/v1/guest/attempts', {});
    for (const question of quiz.questions) {
      const wrong = question.options.map((option) => option.id).filter((id) => !question.correctOptionIds.includes(id));
      const misses = random() < (chanceToMiss.get(question.id) ?? 0);
      // Most guests who are wrong share the same wrong idea, like in real life.
      const wrongPick = wrong[random() < 0.7 ? 0 : 1] ?? 'a';
      const pickedOptionIds = misses ? [wrongPick, ...question.correctOptionIds.slice(1)] : question.correctOptionIds;
      session = await call(token, 'PUT', `/v1/guest/attempts/${session.attempt?.id}/answers/${question.id}`, { pickedOptionIds });
    }
    if (session.attempt?.result?.passed) passed += 1;
    const question = QUESTIONS[number - 1];
    if (question) await call(token, 'POST', '/v1/guest/questions', { question });
    // The front desk already talked to some of them.
    const line = await call<{ guest: GuestLineReply }>(staffApiKey, 'GET', `${path}/guests/${guestRef}`);
    if (line.guest.goOver.length > 0 && number % 4 === 0) await call(staffApiKey, 'PUT', `${path}/guests/${guestRef}/explained`, { explained: true });
  }
  console.log(`${building.name ?? building.id}: ${GUESTS_PER_BUILDING} made-up guests, ${passed} passed`);
}
console.log(`\nOpen ${publicUrl} and go through the menu: arrivals, most missed rules, agent dashboard.`);
