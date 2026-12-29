import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { Problem } from '../domain/problem.ts';
import { findInvitationByToken, type Invitation } from '../store/attempts.ts';
import type { Database } from '../store/database.ts';

/** 256 random bits. The guest gets the token, the database keeps only its hash. */
export function newToken(): { token: string; tokenSha256: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenSha256: sha256(token).toString('hex') };
}

export function requireStaff(request: FastifyRequest, staffApiKey: string): void {
  // Hashes have equal length, so the comparison takes the same time for every wrong key.
  if (!timingSafeEqual(sha256(bearer(request)), sha256(staffApiKey))) {
    throw new Problem('unauthorized', 'A valid staff key is needed');
  }
}

export function requireInvitation(request: FastifyRequest, db: Database, now: Date): Invitation {
  const invitation = findInvitationByToken(db, sha256(bearer(request)).toString('hex'));
  if (!invitation) throw new Problem('unauthorized', 'This link is not valid. Please ask the front desk for a new one');
  if (invitation.expiresAt <= now.toISOString()) {
    throw new Problem('link_expired', 'This link has expired. Please ask the front desk for a new one');
  }
  return invitation;
}

function bearer(request: FastifyRequest): string {
  return /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
}

function sha256(text: string): Buffer {
  return createHash('sha256').update(text).digest();
}
