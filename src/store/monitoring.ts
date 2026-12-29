import type { GenerationReport } from '../agent/generate-quiz.ts';
import type { AnswerOutcome } from '../agent/answer-question.ts';
import type { Database } from './database.ts';

/** Read-only numbers about how the agent works. Nothing here names a guest. */

export interface QuizRun {
  quizId: string;
  runId: string;
  buildingId: string;
  audience: 'shared' | 'retake';
  strategy: string;
  origin: 'model' | 'mixed' | 'template';
  createdAt: string;
  report: GenerationReport;
  tokens: number;
}

/** Every quiz the agent wrote in the period, newest first. */
export function listQuizRuns(db: Database, since: Date): QuizRun[] {
  return db
    .prepare(
      `SELECT q.id AS quizId, q.building_id AS buildingId, q.audience, q.strategy, q.origin, q.created_at AS createdAt, q.report,
              json_extract(q.report, '$.runId') AS runId,
              (SELECT coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0) FROM llm_calls c
               WHERE c.run_id = json_extract(q.report, '$.runId')) AS tokens
       FROM quizzes q WHERE q.created_at >= ? ORDER BY q.created_at DESC, q.rowid DESC`,
    )
    .all(since.toISOString())
    .map((row) => ({ ...row, report: JSON.parse(row['report'] as string) }) as unknown as QuizRun);
}

export interface CallFigures {
  provider: string;
  model: string;
  outcome: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

/** Every model call in the period, newest first. */
export function listCallFigures(db: Database, since: Date): CallFigures[] {
  return db
    .prepare(
      `SELECT provider, model, CASE WHEN outcome = 'http_error' AND http_status < 500 THEN 'refused' ELSE outcome END AS outcome,
              latency_ms AS latencyMs,
              coalesce(input_tokens, 0) AS inputTokens, coalesce(output_tokens, 0) AS outputTokens
       FROM llm_calls WHERE created_at >= ? ORDER BY id DESC`,
    )
    .all(since.toISOString()) as unknown as CallFigures[];
}

export interface GuestFigures {
  buildingId: string;
  links: number;
  finished: number;
  passed: number;
  averageScore: number | null;
  /** Finished, with at least one rule that reception should go over. */
  toExplain: number;
  explained: number;
}

/** How far the guests got whose link was created in the period. Scores are of the first attempt. */
export function listGuestFigures(db: Database, since: Date): GuestFigures[] {
  return db
    .prepare(
      `WITH guests AS (
         SELECT i.building_id, i.explained_at,
                (SELECT final_score FROM attempts a WHERE a.invitation_id = i.id AND a.number = 1) AS first_score,
                (SELECT max(passed) FROM attempts a WHERE a.invitation_id = i.id) AS passed,
                EXISTS (SELECT 1 FROM attempts a JOIN answers an ON an.attempt_id = a.id
                        WHERE a.invitation_id = i.id AND a.completed_at IS NOT NULL AND an.score < 4) AS missed_something
         FROM invitations i WHERE i.created_at >= ?
       )
       SELECT building_id AS buildingId, count(*) AS links, count(first_score) AS finished, coalesce(sum(passed), 0) AS passed,
              round(avg(first_score), 2) AS averageScore, sum(missed_something) AS toExplain,
              sum(missed_something AND explained_at IS NOT NULL) AS explained
       FROM guests GROUP BY building_id ORDER BY building_id`,
    )
    .all(since.toISOString()) as unknown as GuestFigures[];
}

/** How questions about the rules ended in the period. */
export function countRuleQuestions(db: Database, since: Date): Record<AnswerOutcome, number> {
  const counts = { answered: 0, rules_only: 0, not_on_the_page: 0 };
  for (const row of db.prepare('SELECT outcome, count(*) AS n FROM rule_questions WHERE created_at >= ? GROUP BY outcome').all(since.toISOString())) {
    counts[row['outcome'] as AnswerOutcome] = row['n'] as number;
  }
  return counts;
}
