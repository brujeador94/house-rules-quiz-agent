import type { GuestHistory } from '../domain/history.ts';
import { POINTS_PER_QUESTION } from '../domain/scoring.ts';
import { findAttempt, listAnswers, listAttempts, listInvitations, type Attempt, type Invitation } from '../store/attempts.ts';
import type { Database } from '../store/database.ts';
import { guestHistory, loadAttempt, type AttemptRecord } from './attempt-service.ts';

export type GuestStatus = 'not_started' | 'in_progress' | 'passed' | 'go_over_rules';

/** One line per guest: what the agent at the desk needs before the guest arrives. */
export interface GuestLine {
  guestRef: string;
  arrivesOn: string | null;
  status: GuestStatus;
  attempts: number;
  /** Of the last finished attempt. */
  finalScore: number | null;
  /** How many questions of that attempt were fully right. */
  right: number | null;
  asked: number | null;
  completedAt: string | null;
  lastAttemptId: string | null;
  /** The rules to say out loud at check-in, as written on the page. Filled for passed guests too. */
  goOver: GuestHistory['toGoOver'];
  explainedAt: string | null;
}

export function guestLines(db: Database, buildingId: string, filter: { arrivesOn?: string | undefined; limit: number }): GuestLine[] {
  return listInvitations(db, buildingId, filter).map((invitation) => guestLine(db, invitation));
}

function guestLine(db: Database, invitation: Invitation): GuestLine {
  const attempts = listAttempts(db, invitation.id);
  const finished = attempts.filter((attempt) => attempt.completedAt !== null).at(-1);
  const scores = finished ? listAnswers(db, finished.id).map((answer) => answer.score) : null;
  return {
    guestRef: invitation.guestRef,
    arrivesOn: invitation.arrivesOn,
    status: statusOf(attempts, finished),
    attempts: attempts.length,
    finalScore: finished?.finalScore ?? null,
    right: scores && scores.filter((score) => score === POINTS_PER_QUESTION).length,
    asked: scores && scores.length,
    completedAt: finished?.completedAt ?? null,
    lastAttemptId: (finished ?? attempts.at(-1))?.id ?? null,
    goOver: guestHistory(db, invitation).toGoOver,
    explainedAt: invitation.explainedAt,
  };
}

/** Everything about one guest: the line above and every attempt with every answer, newest first. */
export function guestDetail(db: Database, invitation: Invitation): { guest: GuestLine; attempts: AttemptRecord[] } {
  return {
    guest: guestLine(db, invitation),
    attempts: listAttempts(db, invitation.id)
      .map((attempt) => loadAttempt(db, attempt))
      .reverse(),
  };
}

function statusOf(attempts: readonly Attempt[], finished: Attempt | undefined): GuestStatus {
  if (finished) return finished.passed ? 'passed' : 'go_over_rules';
  return attempts.length > 0 ? 'in_progress' : 'not_started';
}

export interface MissedInAttempt {
  questionId: string;
  position: number;
  prompt: string;
  score: number;
  /** Points lost times the weight of the question: how much this mistake cost in the final score. */
  weightedPointsLost: number;
}

/** What went wrong in one attempt, costliest mistake first. */
export function missedInAttempt({ attempt, quiz, answers }: AttemptRecord): MissedInAttempt[] {
  if (attempt.completedAt === null) return [];
  return quiz.questions
    .map((question) => {
      const score = answers.find((answer) => answer.questionId === question.id)?.score ?? 0;
      const lost = (POINTS_PER_QUESTION - score) * question.weight;
      return {
        questionId: question.id,
        position: question.position,
        prompt: question.prompt,
        score,
        weightedPointsLost: Math.round(lost * 10_000) / 10_000,
      };
    })
    .filter((question) => question.score < POINTS_PER_QUESTION)
    .sort((a, b) => b.weightedPointsLost - a.weightedPointsLost);
}

export function findAttemptRecord(db: Database, attemptId: string): AttemptRecord | null {
  const attempt = findAttempt(db, attemptId);
  return attempt ? loadAttempt(db, attempt) : null;
}
