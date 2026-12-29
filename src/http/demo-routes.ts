import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Problem } from '../domain/problem.ts';
import { findBuilding, listBuildings } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { BuildingId, DemoBuilding, ErrorReply, InvitationBody, InvitationReply } from './contracts.ts';
import type { CreateQuizLink } from './quiz-link.ts';

/**
 * Visitors of a public demo take the quiz without a booking and without a key. Everywhere else the list is
 * empty, the second address does not exist, and a guest needs the link from the front desk.
 */
export function demoRoutes(deps: { db: Database; publicDemo: boolean; createLink: CreateQuizLink }): FastifyPluginAsyncZod {
  const { db, publicDemo, createLink } = deps;

  return async (app) => {
    const docs = { tags: ['Demo'] };

    app.get(
      '/buildings',
      {
        schema: {
          ...docs,
          summary: 'The buildings whose quiz a visitor can try. Empty when this is not a public demo.',
          response: { 200: z.array(DemoBuilding) },
        },
      },
      async () => (publicDemo ? listBuildings(db).map(({ id, name }) => ({ id, name })) : []),
    );
    if (!publicDemo) return;

    app.post(
      '/buildings/:buildingId/invitations',
      {
        // Per address, and enough for a team that shares one. A script cannot fill the list of arrivals.
        config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
        schema: {
          ...docs,
          summary: 'Create a quiz link for a test guest.',
          params: z.object({ buildingId: BuildingId }),
          body: InvitationBody.pick({ arrivesOn: true }),
          response: { 201: InvitationReply, 400: ErrorReply, 404: ErrorReply, 422: ErrorReply, 502: ErrorReply },
        },
      },
      async ({ params: { buildingId }, body: { arrivesOn = null } }, reply) => {
        const building = findBuilding(db, buildingId);
        if (!building) throw new Problem('not_found', 'There is no such building');
        return reply.code(201).send(await createLink(building, `TRY-${randomUUID().slice(0, 8).toUpperCase()}`, arrivesOn));
      },
    );
  };
}
