import { randomUUID } from 'node:crypto';
import type { GeneratedQuiz, GenerationReport } from '../agent/generate-quiz.ts';
import type { Question, Strategy } from '../domain/quiz.ts';
import { inTransaction, type Database } from './database.ts';

export interface Quiz {
  id: string;
  buildingId: string;
  audience: 'shared' | 'retake';
  strategy: Strategy;
  origin: GeneratedQuiz['origin'];
  promptVersion: string;
  report: GenerationReport;
  createdAt: string;
  questions: Question[];
}

export interface NewQuiz extends Omit<GeneratedQuiz, 'trace'> {
  buildingId: string;
  snapshotId: string;
  audience: Quiz['audience'];
  strategy: Strategy;
  promptVersion: string;
}

export function insertQuiz(db: Database, quiz: NewQuiz, now: Date): Quiz {
  const id = randomUUID();
  inTransaction(db, () => {
    db.prepare(
      `INSERT INTO quizzes (id, building_id, snapshot_id, audience, strategy, origin, prompt_version, report, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      quiz.buildingId,
      quiz.snapshotId,
      quiz.audience,
      quiz.strategy,
      quiz.origin,
      quiz.promptVersion,
      JSON.stringify(quiz.report),
      now.toISOString(),
    );
    const insertQuestion = db.prepare(
      `INSERT INTO questions (id, quiz_id, position, weight, kind, prompt, options, correct_option_ids, section, rules, origin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const q of quiz.questions) {
      insertQuestion.run(
        q.id,
        id,
        q.position,
        q.weight,
        q.kind,
        q.prompt,
        JSON.stringify(q.options),
        JSON.stringify(q.correctOptionIds),
        q.section,
        JSON.stringify(q.rules),
        q.origin,
      );
    }
  });
  return findQuiz(db, id) as Quiz;
}

export function findQuiz(db: Database, id: string): Quiz | undefined {
  const row = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id);
  if (!row) return undefined;
  return {
    id,
    buildingId: row['building_id'] as string,
    audience: row['audience'] as Quiz['audience'],
    strategy: row['strategy'] as Strategy,
    origin: row['origin'] as Quiz['origin'],
    promptVersion: row['prompt_version'] as string,
    report: JSON.parse(row['report'] as string) as GenerationReport,
    createdAt: row['created_at'] as string,
    questions: listQuestions(db, id),
  };
}

/** The quiz every new guest gets: the newest one made from exactly this version of the page. */
export function findSharedQuiz(db: Database, buildingId: string, rulesSha256: string): Quiz | undefined {
  const row = db
    .prepare(
      `SELECT q.id FROM quizzes q JOIN rules_snapshots s ON s.id = q.snapshot_id
       WHERE q.building_id = ? AND q.audience = 'shared' AND s.sha256 = ?
       ORDER BY q.created_at DESC, q.rowid DESC LIMIT 1`,
    )
    .get(buildingId, rulesSha256);
  return row ? findQuiz(db, row['id'] as string) : undefined;
}

function listQuestions(db: Database, quizId: string): Question[] {
  return db
    .prepare('SELECT * FROM questions WHERE quiz_id = ? ORDER BY position')
    .all(quizId)
    .map((row) => ({
      id: row['id'] as string,
      position: row['position'] as number,
      weight: row['weight'] as number,
      kind: row['kind'] as Question['kind'],
      prompt: row['prompt'] as string,
      options: JSON.parse(row['options'] as string) as Question['options'],
      correctOptionIds: JSON.parse(row['correct_option_ids'] as string) as string[],
      section: row['section'] as string,
      rules: JSON.parse(row['rules'] as string) as Question['rules'],
      origin: row['origin'] as Question['origin'],
    }));
}
