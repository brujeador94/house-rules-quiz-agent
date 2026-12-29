import type { CallRecord } from '../llm/chain.ts';
import type { Database } from './database.ts';

/** Read-only questions about the stored data, plus the log of model calls. */

export interface MissedQuestion {
  questionId: string;
  section: string;
  prompt: string;
  rule: string;
  timesAsked: number;
  timesMissed: number;
  /** From 0 to 1. A partly right answer counts as missed. */
  missRate: number;
  averageScore: number;
  /** What guests believe instead of the rule. */
  mostPickedWrongAnswer: { text: string; picks: number } | null;
}

/**
 * First attempts only. A retake asks about rules the guest was just told about, so it says nothing
 * about how clear the page is.
 */
const FIRST_ATTEMPT_ANSWERS = `
  FROM answers an
  JOIN attempts a    ON a.id = an.attempt_id AND a.completed_at IS NOT NULL AND a.number = 1
  JOIN invitations i ON i.id = a.invitation_id AND i.building_id = :building
  JOIN questions q   ON q.id = an.question_id`;

export function mostMissed(db: Database, buildingId: string, limit: number): MissedQuestion[] {
  const rows = db
    .prepare(
      `SELECT q.id AS questionId, q.section, q.prompt, q.options, q.correct_option_ids AS correctIds,
              (SELECT group_concat(json_extract(value, '$.text'), ' ') FROM json_each(q.rules)) AS rule,
              count(*) AS timesAsked, sum(an.score < 4) AS timesMissed, avg(an.score) AS averageScore
       ${FIRST_ATTEMPT_ANSWERS}
       GROUP BY q.id
       HAVING timesMissed > 0
       ORDER BY 1.0 * timesMissed / timesAsked DESC, timesMissed DESC, averageScore
       LIMIT :limit`,
    )
    .all({ building: buildingId, limit });

  const wrongPicks = db.prepare(
    `SELECT pick.value AS optionId, count(*) AS picks
     ${FIRST_ATTEMPT_ANSWERS}, json_each(an.picked_option_ids) pick
     WHERE q.id = :question AND pick.value NOT IN (SELECT value FROM json_each(q.correct_option_ids))
     GROUP BY pick.value ORDER BY picks DESC, optionId LIMIT 1`,
  );

  return rows.map((row) => {
    const top = wrongPicks.get({ building: buildingId, question: row['questionId'] as string });
    const options = JSON.parse(row['options'] as string) as Array<{ id: string; text: string }>;
    const timesAsked = row['timesAsked'] as number;
    const timesMissed = row['timesMissed'] as number;
    return {
      questionId: row['questionId'] as string,
      section: row['section'] as string,
      prompt: row['prompt'] as string,
      rule: row['rule'] as string,
      timesAsked,
      timesMissed,
      missRate: round(timesMissed / timesAsked),
      averageScore: round(row['averageScore'] as number),
      mostPickedWrongAnswer: top
        ? { text: options.find((option) => option.id === top['optionId'])?.text ?? '', picks: top['picks'] as number }
        : null,
    };
  });
}

/** Share of guests who missed each rule. Feeds the by_past_mistakes strategy. */
export function missRatesByRule(db: Database, buildingId: string): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT json_extract(rule.value, '$.key') AS key, avg(an.score < 4) AS missRate
       ${FIRST_ATTEMPT_ANSWERS}, json_each(q.rules) rule
       GROUP BY key`,
    )
    .all({ building: buildingId });
  return new Map(rows.map((row) => [row['key'] as string, row['missRate'] as number]));
}

export function insertCall(db: Database, call: CallRecord, now: Date): void {
  db.prepare(
    `INSERT INTO llm_calls (run_id, purpose, provider, model, served_by, outcome, http_status, latency_ms,
                            input_tokens, output_tokens, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    call.runId,
    call.purpose,
    call.provider,
    call.model,
    call.servedBy,
    call.outcome,
    call.httpStatus,
    call.latencyMs,
    call.inputTokens,
    call.outputTokens,
    call.error,
    now.toISOString(),
  );
}

export interface StoredCall extends CallRecord {
  createdAt: string;
}

export function listCalls(db: Database, limit: number): StoredCall[] {
  return db
    .prepare(
      `SELECT run_id AS runId, purpose, provider, model, served_by AS servedBy, outcome, http_status AS httpStatus,
              latency_ms AS latencyMs, input_tokens AS inputTokens, output_tokens AS outputTokens, error,
              created_at AS createdAt
       FROM llm_calls ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as unknown as StoredCall[];
}

export interface ModelStats {
  provider: string;
  model: string;
  calls: number;
  failures: number;
  averageLatencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

export function modelStats(db: Database): ModelStats[] {
  return db
    .prepare(
      `SELECT provider, model, count(*) AS calls, sum(outcome <> 'ok') AS failures,
              CAST(round(avg(latency_ms)) AS INTEGER) AS averageLatencyMs,
              coalesce(sum(input_tokens), 0) AS inputTokens, coalesce(sum(output_tokens), 0) AS outputTokens
       FROM llm_calls GROUP BY provider, model ORDER BY calls DESC`,
    )
    .all() as unknown as ModelStats[];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
