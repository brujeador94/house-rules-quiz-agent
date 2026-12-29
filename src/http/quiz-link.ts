import type { QuizService } from '../services/quiz-service.ts';
import { saveInvitation } from '../store/attempts.ts';
import type { Building } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { newToken } from './auth.ts';
import type { InvitationReply } from './contracts.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export type CreateQuizLink = (building: Building, guestRef: string, arrivesOn: string | null) => Promise<InvitationReply>;

/** The quiz link of one guest. A second one for the same guest replaces the first and keeps the attempts. */
export function quizLinks(deps: {
  db: Database;
  quizzes: QuizService;
  publicUrl: string;
  linkDays: number;
  now: () => Date;
}): CreateQuizLink {
  const { db, quizzes, publicUrl, linkDays, now } = deps;
  return async (building, guestRef, arrivesOn) => {
    // First the quiz, so the guest does not wait for a model.
    await quizzes.current(building);
    const { token, tokenSha256 } = newToken();
    const expiresAt = new Date(now().getTime() + linkDays * DAY_MS);
    const { replaced } = saveInvitation(db, { buildingId: building.id, guestRef, tokenSha256, expiresAt, arrivesOn }, now());
    return {
      guestRef,
      // After the #, so the token never reaches a server log or another site.
      url: `${publicUrl}/quiz#${token}`,
      expiresAt: expiresAt.toISOString(),
      replacedEarlierLink: replaced,
    };
  };
}
