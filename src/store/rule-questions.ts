import type { AnswerOutcome } from '../agent/answer-question.ts';
import type { Database } from './database.ts';

export interface RuleQuestion {
  id: string;
  askedBy: 'guest' | 'staff';
  question: string;
  outcome: AnswerOutcome;
  text: string;
  rules: Array<{ section: string; text: string }>;
  createdAt: string;
}

export function insertRuleQuestion(db: Database, buildingId: string, item: RuleQuestion): void {
  db.prepare(
    `INSERT INTO rule_questions (id, building_id, asked_by, question, outcome, text, rules, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(item.id, buildingId, item.askedBy, item.question, item.outcome, item.text, JSON.stringify(item.rules), item.createdAt);
}

/** Newest first. */
export function listRuleQuestions(
  db: Database,
  buildingId: string,
  { outcome, limit }: { outcome?: AnswerOutcome | undefined; limit: number },
): RuleQuestion[] {
  return db
    .prepare(
      `SELECT id, asked_by AS askedBy, question, outcome, text, rules, created_at AS createdAt FROM rule_questions
       WHERE building_id = :building AND (:outcome IS NULL OR outcome = :outcome)
       ORDER BY created_at DESC, rowid DESC LIMIT :limit`,
    )
    .all({ building: buildingId, outcome: outcome ?? null, limit })
    .map((row) => ({ ...row, rules: JSON.parse(row['rules'] as string) }) as unknown as RuleQuestion);
}
