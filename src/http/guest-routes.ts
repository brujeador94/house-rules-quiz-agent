import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Problem } from '../domain/problem.ts';
import { optionTexts, ruleText } from '../domain/quiz.ts';
import { POINTS_PER_QUESTION } from '../domain/scoring.ts';
import type { AttemptRecord, AttemptService } from '../services/attempt-service.ts';
import type { QuestionService } from '../services/question-service.ts';
import { listAttempts, type Invitation } from '../store/attempts.ts';
import { findBuilding, type Building } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { requireInvitation } from './auth.ts';
import {
  AnswerBody,
  ErrorReply,
  GuestSession,
  QuestionBody,
  QuestionReply,
  RuleTopic,
  StartAttemptBody,
  type GuestAttempt,
} from './contracts.ts';

declare module 'fastify' {
  interface FastifyRequest {
    invitation: Invitation;
  }
}

/** What a guest can do with the link: look, start, answer, retake, and ask about the rules. */
export function guestRoutes(deps: {
  db: Database;
  attempts: AttemptService;
  questions: QuestionService;
  maxAttempts: number;
  now: () => Date;
}): FastifyPluginAsyncZod {
  const { db, attempts, questions, maxAttempts, now } = deps;

  const sessionOf = (invitation: Invitation, record: AttemptRecord | null): GuestSession => {
    const all = listAttempts(db, invitation.id);
    return {
      buildingName: findBuilding(db, invitation.buildingId)?.name ?? invitation.buildingId,
      attemptsUsed: all.length,
      attemptsAllowed: maxAttempts,
      canRetake: attempts.retakeBlockedBy(all) === null,
      attempt: record && toGuestAttempt(record),
    };
  };

  /** During a quiz the rules would be the answer key. */
  const afterTheQuiz = (invitation: Invitation): Building => {
    const building = findBuilding(db, invitation.buildingId);
    if (!building || !attempts.latest(invitation)?.attempt.completedAt) {
      throw new Problem('quiz_not_finished', 'Finish the quiz first. Then you can ask anything about the rules');
    }
    return building;
  };

  return async (app) => {
    app.decorateRequest('invitation', null as unknown as Invitation);
    app.addHook('onRequest', async (request) => {
      request.invitation = requireInvitation(request, db, now());
    });
    const docs = { tags: ['Guest'], security: [{ guestLink: [] }] };

    app.get(
      '/session',
      {
        schema: {
          ...docs,
          summary: 'The state of the quiz. Call it on every page load.',
          description: 'A reload returns the same attempt, the same questions in the same order, and the answers given so far.',
          response: { 200: GuestSession, 401: ErrorReply, 410: ErrorReply },
        },
      },
      async ({ invitation }) => sessionOf(invitation, attempts.latest(invitation)),
    );

    app.post(
      '/attempts',
      {
        config: {
          rateLimit: {
            max: 10,
            timeWindow: '1 minute',
            // After the check of the link, so that the limit is per guest and not per address.
            hook: 'preHandler',
            keyGenerator: (request) => request.invitation.id,
          },
        },
        schema: {
          ...docs,
          summary: 'Start the quiz, continue it, or retake it.',
          description:
            'Safe to repeat: while an attempt is open it is returned, never doubled. A retake needs the id of the finished attempt.',
          body: StartAttemptBody,
          response: { 200: GuestSession, 401: ErrorReply, 409: ErrorReply, 502: ErrorReply },
        },
      },
      async ({ invitation, body }) =>
        sessionOf(
          invitation,
          body.retakeOf ? await attempts.retake(invitation, body.retakeOf) : await attempts.start(invitation),
        ),
    );

    app.put(
      '/attempts/:attemptId/answers/:questionId',
      {
        schema: {
          ...docs,
          summary: 'Answer one question.',
          description:
            'Saved and scored at once, and final. The same answer again returns 200, a different one 409. The last answer closes the attempt and returns the result.',
          params: z.object({ attemptId: z.uuid(), questionId: z.uuid() }),
          body: AnswerBody,
          response: { 200: GuestSession, 400: ErrorReply, 401: ErrorReply, 404: ErrorReply, 409: ErrorReply },
        },
      },
      async ({ invitation, params, body }) =>
        sessionOf(invitation, attempts.answer(invitation, params.attemptId, params.questionId, body.pickedOptionIds)),
    );

    app.post(
      '/questions',
      {
        config: {
          rateLimit: {
            max: 10,
            timeWindow: '10 minutes',
            hook: 'preHandler',
            keyGenerator: (request) => `ask:${request.invitation.id}`,
          },
        },
        schema: {
          ...docs,
          summary: 'Ask something about the house rules.',
          description:
            'Possible after the quiz, not during it: otherwise the answer would be one question away. The answer comes only from the rules page and names the rules it uses.',
          body: QuestionBody,
          response: { 200: QuestionReply, 400: ErrorReply, 401: ErrorReply, 409: ErrorReply, 502: ErrorReply },
        },
      },
      async ({ invitation, body }) => questions.ask(afterTheQuiz(invitation), body.question, 'guest'),
    );

    app.get(
      '/rules',
      {
        schema: {
          ...docs,
          summary: 'All house rules by topic, word for word.',
          description: 'Possible after the quiz, like a question. For a guest whose question has no answer on the page.',
          response: { 200: z.array(RuleTopic), 401: ErrorReply, 409: ErrorReply, 502: ErrorReply },
        },
      },
      async ({ invitation }) => questions.topics(afterTheQuiz(invitation)),
    );
  };
}

/** The guest's view. Right answers and scores appear only when the attempt is finished. */
function toGuestAttempt({ attempt, quiz, answers }: AttemptRecord): GuestAttempt {
  const answerTo = (questionId: string) => answers.find((answer) => answer.questionId === questionId);
  return {
    id: attempt.id,
    number: attempt.number,
    questions: quiz.questions.map((question) => ({
      id: question.id,
      position: question.position,
      prompt: question.prompt,
      choose: question.correctOptionIds.length,
      options: question.options,
      pickedOptionIds: answerTo(question.id)?.pickedOptionIds ?? null,
    })),
    result:
      attempt.finalScore === null || attempt.passScore === null || attempt.passed === null
        ? null
        : {
            finalScore: attempt.finalScore,
            maxScore: POINTS_PER_QUESTION,
            passScore: attempt.passScore,
            passed: attempt.passed,
            review: quiz.questions.map((question) => {
              const answer = answerTo(question.id);
              return {
                position: question.position,
                prompt: question.prompt,
                picked: optionTexts(question, answer?.pickedOptionIds ?? []),
                correct: optionTexts(question, question.correctOptionIds),
                score: answer?.score ?? 0,
                rule: ruleText(question),
              };
            }),
          },
  };
}
