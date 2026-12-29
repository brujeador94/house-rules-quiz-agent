import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Problem } from '../domain/problem.ts';
import { optionTexts, ruleText, type Strategy } from '../domain/quiz.ts';
import type { ModelChain } from '../llm/chain.ts';
import { checkRulesUrl, RulesUnavailableError } from '../rules/fetch-rules.ts';
import type { AttemptRecord } from '../services/attempt-service.ts';
import { findAttemptRecord, guestDetail, guestLines, missedInAttempt } from '../services/front-desk-service.ts';
import type { QuestionService } from '../services/question-service.ts';
import type { QuizService } from '../services/quiz-service.ts';
import { findInvitationByRef, saveInvitation, setExplained, type Invitation } from '../store/attempts.ts';
import { findBuilding, listBuildings, saveBuilding, type Building } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { listCalls, modelStats, mostMissed } from '../store/reports.ts';
import { listRuleQuestions } from '../store/rule-questions.ts';
import { newToken, requireStaff } from './auth.ts';
import {
  BuildingBody,
  BuildingId,
  BuildingReply,
  ErrorReply,
  ExplainedBody,
  GuestLineReply,
  InvitationBody,
  InvitationReply,
  MissedQuestionReply,
  ModelCallsReply,
  MonitoringReply,
  NewQuizBody,
  QuestionBody,
  RuleQuestionReply,
  StaffAttempt,
  StaffGuest,
  StaffQuiz,
} from './contracts.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const Limit = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

/** What the front desk and operations can do with the staff key. */
export function staffRoutes(deps: {
  db: Database;
  quizzes: QuizService;
  questions: QuestionService;
  chain: ModelChain;
  readMonitoring: (days: number) => MonitoringReply;
  staffApiKey: string;
  allowedRulesHosts: readonly string[];
  strategy: Strategy;
  publicUrl: string;
  linkDays: number;
  now: () => Date;
}): FastifyPluginAsyncZod {
  const { db, quizzes, questions, now } = deps;

  const building = (id: string): Building => found(findBuilding(db, id), 'building');
  const guest = (buildingId: string, guestRef: string): Invitation =>
    found(findInvitationByRef(db, building(buildingId).id, guestRef), 'guest in this building');

  return async (app) => {
    app.addHook('onRequest', async (request) => requireStaff(request, deps.staffApiKey));
    const docs = { tags: ['Staff'], security: [{ staffKey: [] }] };
    const params = z.object({ buildingId: BuildingId });
    const errors = { 400: ErrorReply, 401: ErrorReply, 404: ErrorReply };

    app.get(
      '/buildings',
      { schema: { ...docs, summary: 'All buildings and their rules pages.', response: { 200: z.array(BuildingReply) } } },
      async () => listBuildings(db),
    );

    app.put(
      '/buildings/:buildingId',
      {
        schema: {
          ...docs,
          summary: 'Add a building, or point it at another rules page. No code change, no restart.',
          params,
          body: BuildingBody,
          response: { 200: BuildingReply, ...errors },
        },
      },
      async ({ params: { buildingId }, body }) => {
        try {
          checkRulesUrl(body.rulesUrl, deps.allowedRulesHosts);
        } catch (error) {
          if (error instanceof RulesUnavailableError) throw new Problem('rules_url_refused', error.message);
          throw error;
        }
        saveBuilding(db, { id: buildingId, rulesUrl: body.rulesUrl }, now());
        return building(buildingId);
      },
    );

    app.get(
      '/buildings/:buildingId/quiz',
      {
        schema: {
          ...docs,
          summary: 'The quiz new guests get now, with the answer key and the report of how it was made.',
          params,
          response: { 200: StaffQuiz, ...errors },
        },
      },
      async ({ params: { buildingId } }) => found(quizzes.find(building(buildingId)), 'quiz yet. Write one first'),
    );

    app.post(
      '/buildings/:buildingId/quiz',
      {
        config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
        schema: {
          ...docs,
          summary: 'Write a new quiz from the current rules page.',
          description: 'New guests get this one from now on. Guests who already started keep theirs. Takes a few seconds.',
          params,
          body: NewQuizBody,
          response: { 201: StaffQuiz, ...errors, 422: ErrorReply, 502: ErrorReply },
        },
      },
      async ({ params: { buildingId }, body }, reply) =>
        reply.code(201).send(await quizzes.renew(building(buildingId), body.strategy ?? deps.strategy)),
    );

    app.post(
      '/buildings/:buildingId/invitations',
      {
        schema: {
          ...docs,
          summary: 'Create the quiz link for one booking.',
          description:
            'Also makes sure the building has a quiz, so the guest does not wait for a model. A second call for the same booking replaces the link and keeps the attempts.',
          params,
          body: InvitationBody,
          response: { 201: InvitationReply, ...errors, 422: ErrorReply, 502: ErrorReply },
        },
      },
      async ({ params: { buildingId }, body: { guestRef, arrivesOn = null } }, reply) => {
        await quizzes.current(building(buildingId));
        const { token, tokenSha256 } = newToken();
        const expiresAt = new Date(now().getTime() + deps.linkDays * DAY_MS);
        const { replaced } = saveInvitation(db, { buildingId, guestRef, tokenSha256, expiresAt, arrivesOn }, now());
        return reply.code(201).send({
          guestRef,
          // After the #, so the token never reaches a server log or another site.
          url: `${deps.publicUrl}/quiz#${token}`,
          expiresAt: expiresAt.toISOString(),
          replacedEarlierLink: replaced,
        });
      },
    );

    app.get(
      '/buildings/:buildingId/guests',
      {
        schema: {
          ...docs,
          summary: 'One line per guest: passed or not, and the rules to go over at check-in.',
          params,
          querystring: Limit.extend({ arrivesOn: z.iso.date().optional().describe('Only the guests who arrive on this day.') }),
          response: { 200: z.array(GuestLineReply), ...errors },
        },
      },
      async ({ params: { buildingId }, query }) => guestLines(db, building(buildingId).id, query),
    );

    const guestParams = params.extend({ guestRef: InvitationBody.shape.guestRef });
    app.get(
      '/buildings/:buildingId/guests/:guestRef',
      {
        schema: {
          ...docs,
          summary: 'One guest in full: every attempt, every answer, the right answer and the rule behind it.',
          params: guestParams,
          response: { 200: StaffGuest, ...errors },
        },
      },
      async ({ params: { buildingId, guestRef } }) => {
        const detail = guestDetail(db, guest(buildingId, guestRef));
        return { guest: detail.guest, attempts: detail.attempts.map(toStaffAttempt) };
      },
    );

    app.put(
      '/buildings/:buildingId/guests/:guestRef/explained',
      {
        schema: {
          ...docs,
          summary: 'Note that the front desk went over the rules with this guest, or take the note back.',
          params: guestParams,
          body: ExplainedBody,
          response: { 200: GuestLineReply, ...errors },
        },
      },
      async ({ params: { buildingId, guestRef }, body }) => {
        const { id } = guest(buildingId, guestRef);
        setExplained(db, id, body.explained ? now() : null);
        return guestDetail(db, guest(buildingId, guestRef)).guest;
      },
    );

    app.post(
      '/buildings/:buildingId/questions',
      {
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: {
          ...docs,
          summary: 'Ask something about the house rules, for example while a guest stands at the desk.',
          params,
          body: QuestionBody,
          response: { 200: RuleQuestionReply, ...errors, 502: ErrorReply },
        },
      },
      async ({ params: { buildingId }, body }) => questions.ask(building(buildingId), body.question, 'staff'),
    );

    app.get(
      '/buildings/:buildingId/questions',
      {
        schema: {
          ...docs,
          summary: 'What guests and staff asked about the rules.',
          description: 'With outcome=not_on_the_page this is the list of what is missing on the rules page.',
          params,
          querystring: Limit.extend({ outcome: RuleQuestionReply.shape.outcome.optional() }),
          response: { 200: z.array(RuleQuestionReply), ...errors },
        },
      },
      async ({ params: { buildingId }, query }) => listRuleQuestions(db, building(buildingId).id, query),
    );

    app.get(
      '/attempts/:attemptId',
      {
        schema: {
          ...docs,
          summary: 'One attempt in full, with the questions that cost the guest most.',
          params: z.object({ attemptId: z.uuid() }),
          response: { 200: StaffAttempt, ...errors },
        },
      },
      async ({ params: { attemptId } }) => toStaffAttempt(found(findAttemptRecord(db, attemptId), 'attempt')),
    );

    app.get(
      '/buildings/:buildingId/most-missed',
      {
        schema: {
          ...docs,
          summary: 'The questions guests get wrong most, with the rule and the most common wrong answer.',
          description: 'Counts first attempts only: a retake asks about rules the guest was just told about.',
          params,
          querystring: Limit,
          response: { 200: z.array(MissedQuestionReply), ...errors },
        },
      },
      async ({ params: { buildingId }, query }) => mostMissed(db, building(buildingId).id, query.limit),
    );

    app.get(
      '/model-calls',
      {
        schema: {
          ...docs,
          summary: 'Every model call: which model, how long, how many tokens, and why it failed.',
          querystring: Limit,
          response: { 200: ModelCallsReply, 401: ErrorReply },
        },
      },
      async ({ query }) => ({
        configured: deps.chain.models.map((model) => `${model.provider}:${model.model}`),
        models: modelStats(db),
        recent: listCalls(db, query.limit),
      }),
    );

    app.get(
      '/monitoring',
      {
        schema: {
          ...docs,
          summary: 'How the agent is doing: alerts, quality of the questions, speed, failures and results of the guests.',
          querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
          response: { 200: MonitoringReply, 400: ErrorReply, 401: ErrorReply },
        },
      },
      async ({ query }) => deps.readMonitoring(query.days),
    );
  };
}

function found<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Problem('not_found', `There is no such ${what}`);
  return value;
}

function toStaffAttempt(record: AttemptRecord): StaffAttempt {
  const { attempt, quiz, answers } = record;
  return {
    id: attempt.id,
    number: attempt.number,
    startedAt: attempt.startedAt,
    completedAt: attempt.completedAt,
    finalScore: attempt.finalScore,
    passScore: attempt.passScore,
    passed: attempt.passed,
    quizId: quiz.id,
    answers: quiz.questions.flatMap((question) => {
      const answer = answers.find(({ questionId }) => questionId === question.id);
      if (!answer) return [];
      return {
        questionId: question.id,
        position: question.position,
        weight: question.weight,
        section: question.section,
        prompt: question.prompt,
        picked: optionTexts(question, answer.pickedOptionIds),
        correct: optionTexts(question, question.correctOptionIds),
        score: answer.score,
        rule: ruleText(question),
      };
    }),
    missed: missedInAttempt(record),
  };
}
