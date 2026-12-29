import { summariseHistory, type GuestHistory } from '../domain/history.ts';
import { Problem } from '../domain/problem.ts';
import type { Question } from '../domain/quiz.ts';
import { finalScore, scoreAnswer } from '../domain/scoring.ts';
import {
  completeAttempt,
  findAttempt,
  insertAnswer,
  insertAttempt,
  listAnswers,
  listAttempts,
  type Answer,
  type Attempt,
  type Invitation,
} from '../store/attempts.ts';
import { findBuilding, type Building } from '../store/buildings.ts';
import { inTransaction, type Database } from '../store/database.ts';
import { findQuiz, type Quiz } from '../store/quizzes.ts';
import type { QuizService } from './quiz-service.ts';

/** Everything about one attempt, loaded together. */
export interface AttemptRecord {
  attempt: Attempt;
  quiz: Quiz;
  answers: Answer[];
}

export interface AttemptService {
  /** Opens the first attempt, or returns the open one. Safe to call twice. */
  start(invitation: Invitation): Promise<AttemptRecord>;
  /** Opens a new attempt after a finished one that was not passed. The old one stays as it is. */
  retake(invitation: Invitation, attemptId: string): Promise<AttemptRecord>;
  /** Stores and scores one answer. The last answer closes the attempt. */
  answer(invitation: Invitation, attemptId: string, questionId: string, picked: readonly string[]): AttemptRecord;
  /** The attempt a guest sees when the page loads. */
  latest(invitation: Invitation): AttemptRecord | null;
  /** Why the guest cannot retake now, or null when a retake is possible. */
  retakeBlockedBy(attempts: readonly Attempt[]): string | null;
}

export function createAttemptService(deps: {
  db: Database;
  quizzes: QuizService;
  passScore: number;
  maxAttempts: number;
  now: () => Date;
}): AttemptService {
  const { db, quizzes, passScore, maxAttempts, now } = deps;

  const findOpen = (invitation: Invitation): Attempt | undefined =>
    listAttempts(db, invitation.id).find((attempt) => attempt.completedAt === null);

  function open(invitation: Invitation, quiz: Quiz): AttemptRecord {
    // Writing a quiz takes seconds. Another tab may have opened the attempt in the meantime.
    const existing = findOpen(invitation);
    if (existing) return loadAttempt(db, existing);
    const number = listAttempts(db, invitation.id).length + 1;
    return loadAttempt(db, insertAttempt(db, { invitationId: invitation.id, quizId: quiz.id, number }, now()));
  }

  /** Scores come from the stored rows, never from the request. */
  function complete(attempt: Attempt, quiz: Quiz): void {
    const scores = new Map(listAnswers(db, attempt.id).map((answer) => [answer.questionId, answer.score]));
    const score = finalScore(quiz.questions.map(({ id, weight }) => ({ weight, score: scores.get(id) ?? 0 })));
    // The pass score is stored too: a later change of the setting does not change old results.
    completeAttempt(db, attempt.id, { finalScore: score, passScore, passed: score >= passScore }, now());
  }

  function retakeBlockedBy(attempts: readonly Attempt[]): string | null {
    const last = attempts.at(-1);
    if (!last?.completedAt) return 'There is no finished attempt to retake';
    if (last.passed) return 'This quiz is already passed';
    if (attempts.length >= maxAttempts) return 'All attempts are used. The front desk will go over the rules at check-in';
    return null;
  }

  return {
    retakeBlockedBy,

    async start(invitation) {
      const attempts = listAttempts(db, invitation.id);
      const existing = attempts.find((attempt) => attempt.completedAt === null);
      if (existing) return loadAttempt(db, existing);
      if (attempts.length > 0) throw new Problem('attempt_completed', 'This quiz is finished. A retake must be asked for');
      return open(invitation, await quizzes.current(buildingOf(db, invitation)));
    },

    async retake(invitation, attemptId) {
      const attempts = listAttempts(db, invitation.id);
      if (!attempts.some((attempt) => attempt.id === attemptId)) throw new Problem('not_found', 'No such attempt');
      const existing = findOpen(invitation);
      if (existing) return loadAttempt(db, existing);
      const blocked = retakeBlockedBy(attempts);
      if (blocked) throw new Problem('retake_not_allowed', blocked);
      const quiz = await quizzes.forRetake(buildingOf(db, invitation), invitation.id, guestHistory(db, invitation));
      return open(invitation, quiz);
    },

    answer(invitation, attemptId, questionId, picked) {
      return inTransaction(db, () => {
        const attempt = findAttempt(db, attemptId);
        if (attempt?.invitationId !== invitation.id) throw new Problem('not_found', 'No such attempt');
        const { quiz, answers } = loadAttempt(db, attempt);
        const question = quiz.questions.find(({ id }) => id === questionId);
        if (!question) throw new Problem('not_found', 'No such question in this attempt');

        const picks = [...new Set(picked)].sort();
        const earlier = answers.find((answer) => answer.questionId === questionId);
        if (earlier) {
          // The same answer again is a retry after a lost connection. Another answer is a change.
          if (earlier.pickedOptionIds.join() === picks.join()) return loadAttempt(db, attempt);
          throw new Problem('already_answered', 'This question is already answered. An answer cannot be changed');
        }

        checkPicks(question, picks);
        const score = scoreAnswer(question.correctOptionIds, picks);
        insertAnswer(db, { attemptId, questionId, pickedOptionIds: picks, score }, now());
        if (answers.length + 1 === quiz.questions.length) complete(attempt, quiz);
        return loadAttempt(db, findAttempt(db, attemptId) ?? attempt);
      });
    },

    latest(invitation) {
      const last = listAttempts(db, invitation.id).at(-1);
      return last ? loadAttempt(db, last) : null;
    },
  };
}

function checkPicks(question: Question, picks: readonly string[]): void {
  if (picks.some((id) => !question.options.some((option) => option.id === id))) {
    throw new Problem('unknown_option', 'The answer names an option that this question does not have');
  }
  const allowed = question.correctOptionIds.length;
  if (picks.length > allowed) {
    throw new Problem('too_many_options', `This question takes ${allowed} option${allowed === 1 ? '' : 's'}, not ${picks.length}`);
  }
}

export function loadAttempt(db: Database, attempt: Attempt): AttemptRecord {
  const quiz = findQuiz(db, attempt.quizId);
  if (!quiz) throw new Error(`Attempt ${attempt.id} has no quiz`);
  return { attempt, quiz, answers: listAnswers(db, attempt.id) };
}

/** What the guest got right and wrong in all finished attempts. */
export function guestHistory(db: Database, invitation: Invitation): GuestHistory {
  const answered = listAttempts(db, invitation.id)
    .filter((attempt) => attempt.completedAt !== null)
    .flatMap((attempt) => {
      const { quiz, answers } = loadAttempt(db, attempt);
      return quiz.questions.map((question) => ({
        question,
        score: answers.find((answer) => answer.questionId === question.id)?.score ?? 0,
      }));
    });
  return summariseHistory(answered);
}

function buildingOf(db: Database, invitation: Invitation): Building {
  const building = findBuilding(db, invitation.buildingId);
  if (!building) throw new Problem('not_found', 'No such building');
  return building;
}
