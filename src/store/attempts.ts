import { randomUUID } from 'node:crypto';
import type { Database } from './database.ts';

export interface Invitation {
  id: string;
  buildingId: string;
  guestRef: string;
  expiresAt: string;
  /** The date in the building, 2026-12-30. Null when nobody told us. */
  arrivesOn: string | null;
  /** When somebody at the front desk went over the rules with this guest. */
  explainedAt: string | null;
}

export interface Attempt {
  id: string;
  invitationId: string;
  quizId: string;
  number: number;
  startedAt: string;
  completedAt: string | null;
  finalScore: number | null;
  passScore: number | null;
  passed: boolean | null;
}

export interface Answer {
  questionId: string;
  pickedOptionIds: string[];
  score: number;
  answeredAt: string;
}

const SELECT_INVITATION = `
  SELECT id, building_id AS buildingId, guest_ref AS guestRef, expires_at AS expiresAt,
         arrives_on AS arrivesOn, explained_at AS explainedAt
  FROM invitations`;

/** A second invitation for the same booking replaces the link and keeps the attempts. */
export function saveInvitation(
  db: Database,
  input: { buildingId: string; guestRef: string; tokenSha256: string; expiresAt: Date; arrivesOn: string | null },
  now: Date,
): { invitation: Invitation; replaced: boolean } {
  const find = db.prepare(`${SELECT_INVITATION} WHERE building_id = ? AND guest_ref = ?`);
  const replaced = find.get(input.buildingId, input.guestRef) !== undefined;
  db.prepare(
    `INSERT INTO invitations (id, building_id, guest_ref, token_sha256, created_at, expires_at, arrives_on)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (building_id, guest_ref) DO UPDATE SET token_sha256 = excluded.token_sha256, expires_at = excluded.expires_at,
                                                        arrives_on = coalesce(excluded.arrives_on, arrives_on)`,
  ).run(
    randomUUID(),
    input.buildingId,
    input.guestRef,
    input.tokenSha256,
    now.toISOString(),
    input.expiresAt.toISOString(),
    input.arrivesOn,
  );
  return { invitation: find.get(input.buildingId, input.guestRef) as unknown as Invitation, replaced };
}

export function findInvitationByToken(db: Database, tokenSha256: string): Invitation | undefined {
  return db.prepare(`${SELECT_INVITATION} WHERE token_sha256 = ?`).get(tokenSha256) as Invitation | undefined;
}

export function findInvitation(db: Database, id: string): Invitation | undefined {
  return db.prepare(`${SELECT_INVITATION} WHERE id = ?`).get(id) as Invitation | undefined;
}

export function findInvitationByRef(db: Database, buildingId: string, guestRef: string): Invitation | undefined {
  return db.prepare(`${SELECT_INVITATION} WHERE building_id = ? AND guest_ref = ?`).get(buildingId, guestRef) as Invitation | undefined;
}

/** Newest invitations first. With a date, only the guests who arrive that day. */
export function listInvitations(
  db: Database,
  buildingId: string,
  { arrivesOn, limit }: { arrivesOn?: string | undefined; limit: number },
): Invitation[] {
  return db
    .prepare(
      `${SELECT_INVITATION} WHERE building_id = :building AND (:day IS NULL OR arrives_on = :day)
       ORDER BY created_at DESC, rowid DESC LIMIT :limit`,
    )
    .all({ building: buildingId, day: arrivesOn ?? null, limit }) as unknown as Invitation[];
}

export function setExplained(db: Database, invitationId: string, explainedAt: Date | null): void {
  // Pressing the button twice keeps the first time.
  db.prepare('UPDATE invitations SET explained_at = CASE WHEN :at IS NULL THEN NULL ELSE coalesce(explained_at, :at) END WHERE id = :id').run({
    id: invitationId,
    at: explainedAt?.toISOString() ?? null,
  });
}

export function insertAttempt(
  db: Database,
  input: { invitationId: string; quizId: string; number: number },
  now: Date,
): Attempt {
  const id = randomUUID();
  db.prepare('INSERT INTO attempts (id, invitation_id, quiz_id, number, started_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    input.invitationId,
    input.quizId,
    input.number,
    now.toISOString(),
  );
  return findAttempt(db, id) as Attempt;
}

export function findAttempt(db: Database, id: string): Attempt | undefined {
  const row = db.prepare('SELECT * FROM attempts WHERE id = ?').get(id);
  return row ? toAttempt(row) : undefined;
}

/** In the order they were taken. */
export function listAttempts(db: Database, invitationId: string): Attempt[] {
  return db.prepare('SELECT * FROM attempts WHERE invitation_id = ? ORDER BY number').all(invitationId).map(toAttempt);
}

export function completeAttempt(
  db: Database,
  id: string,
  result: { finalScore: number; passScore: number; passed: boolean },
  now: Date,
): void {
  db.prepare('UPDATE attempts SET completed_at = ?, final_score = ?, pass_score = ?, passed = ? WHERE id = ?').run(
    now.toISOString(),
    result.finalScore,
    result.passScore,
    result.passed ? 1 : 0,
    id,
  );
}

export function insertAnswer(
  db: Database,
  input: { attemptId: string; questionId: string; pickedOptionIds: string[]; score: number },
  now: Date,
): void {
  db.prepare(
    'INSERT INTO answers (attempt_id, question_id, picked_option_ids, score, answered_at) VALUES (?, ?, ?, ?, ?)',
  ).run(input.attemptId, input.questionId, JSON.stringify(input.pickedOptionIds), input.score, now.toISOString());
}

export function listAnswers(db: Database, attemptId: string): Answer[] {
  return db
    .prepare('SELECT * FROM answers WHERE attempt_id = ? ORDER BY answered_at, rowid')
    .all(attemptId)
    .map((row) => ({
      questionId: row['question_id'] as string,
      pickedOptionIds: JSON.parse(row['picked_option_ids'] as string) as string[],
      score: row['score'] as number,
      answeredAt: row['answered_at'] as string,
    }));
}

function toAttempt(row: Record<string, unknown>): Attempt {
  return {
    id: row['id'] as string,
    invitationId: row['invitation_id'] as string,
    quizId: row['quiz_id'] as string,
    number: row['number'] as number,
    startedAt: row['started_at'] as string,
    completedAt: row['completed_at'] as string | null,
    finalScore: row['final_score'] as number | null,
    passScore: row['pass_score'] as number | null,
    passed: row['passed'] === null ? null : row['passed'] === 1,
  };
}
