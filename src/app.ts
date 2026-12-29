import { fileURLToPath } from 'node:url';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { PROMPT_VERSION } from './agent/prompts.ts';
import type { Random } from './agent/random.ts';
import type { Config } from './config.ts';
import { Problem, type ProblemCode } from './domain/problem.ts';
import { demoRoutes } from './http/demo-routes.ts';
import { guestRoutes } from './http/guest-routes.ts';
import { quizLinks } from './http/quiz-link.ts';
import { staffRoutes } from './http/staff-routes.ts';
import { createModelChain } from './llm/chain.ts';
import { connectLangfuse } from './observability/langfuse.ts';
import { createRulesSource } from './rules/rules-source.ts';
import { createAttemptService } from './services/attempt-service.ts';
import { readGoldResult } from './services/gold-result.ts';
import { readMonitoring } from './services/monitoring-service.ts';
import { createQuestionService } from './services/question-service.ts';
import { createQuizService } from './services/quiz-service.ts';
import { findBuilding, listBuildings, saveBuilding } from './store/buildings.ts';
import type { Database } from './store/database.ts';
import { insertCall } from './store/reports.ts';

const STATUS_OF: Record<ProblemCode, number> = {
  unknown_option: 400,
  too_many_options: 400,
  rules_url_refused: 400,
  unauthorized: 401,
  not_found: 404,
  already_answered: 409,
  attempt_completed: 409,
  retake_not_allowed: 409,
  quiz_not_finished: 409,
  link_expired: 410,
  not_enough_rules: 422,
  rules_unavailable: 502,
};

/** Puts all parts together. Tests call this too, with their own database, clock and randomness. */
export async function buildApp(options: {
  config: Config;
  db: Database;
  now?: () => Date;
  random?: Random;
}): Promise<FastifyInstance> {
  const { config, db, now = () => new Date(), random = Math.random } = options;

  const app = Fastify({
    trustProxy: config.trustProxy,
    bodyLimit: 16 * 1024,
    requestTimeout: 30_000,
    logger: {
      level: config.logLevel,
      // No headers and no addresses in the log: they hold tokens and personal data.
      serializers: { req: ({ method, url }) => ({ method, url }) },
    },
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  for (const building of config.buildings) saveBuilding(db, building, now());

  // Optional. Without keys nothing is connected and nothing is sent.
  const langfuse =
    config.langfuse && connectLangfuse(config.langfuse, (reason) => app.log.warn({ reason }, 'Langfuse did not take the traces'));
  app.addHook('onClose', async () => langfuse?.close());

  const chain = createModelChain({
    models: config.models,
    timeoutMs: config.modelTimeoutMs,
    onCall: (call) => {
      insertCall(db, call, now());
      app.log[call.outcome === 'ok' ? 'info' : 'warn']({ call }, 'model call');
    },
  });
  const rules = createRulesSource({
    db,
    allowedHosts: config.allowedRulesHosts,
    now,
    onStale: (building, reason) => app.log.warn({ building: building.id, reason }, 'rules page is down, using the last version'),
  });
  const quizzes = createQuizService({
    db,
    rules,
    generation: { chain, deadlineMs: config.generationDeadlineMs, random },
    questionsPerQuiz: config.questionsPerQuiz,
    strategy: config.strategy,
    now,
    onGenerated(quiz, building, trace) {
      const { id, audience, strategy, origin, report, questions } = quiz;
      app.log.info({ quiz: id, buildingId: building.id, audience, origin, report }, 'quiz published');
      langfuse?.send(trace, {
        name: 'write quiz',
        tags: [building.id, audience, origin],
        version: PROMPT_VERSION,
        input: { building: findBuilding(db, building.id)?.name ?? building.id, strategy, audience },
        output: questions.map(({ prompt, options, correctOptionIds }) => ({ prompt, options, correctOptionIds })),
        metadata: { quizId: id, fromModel: report.acceptedFromModel, atOnce: report.acceptedAtOnce, independentCheck: report.independentCheck },
        warning: report.stoppedBecause,
      });
    },
  });
  const questions = createQuestionService({
    db,
    rules,
    chain,
    // Somebody is waiting for this one.
    deadlineMs: Math.min(20_000, config.generationDeadlineMs),
    now,
    onAnswered({ runId, question, outcome, text, trace }, building, askedBy) {
      app.log.info({ runId, buildingId: building.id, askedBy, outcome }, 'question answered');
      langfuse?.send(trace, {
        name: 'answer question',
        tags: [building.id, askedBy, outcome],
        version: PROMPT_VERSION,
        input: question,
        output: text,
        metadata: {},
        warning: outcome === 'rules_only' ? 'no written answer' : null,
      });
    },
  });
  const attempts = createAttemptService({
    db,
    quizzes,
    passScore: config.passScore,
    maxAttempts: config.maxAttempts,
    now,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
  });
  // Per address, and wide: all guests on the Wi-Fi of a building share one. The routes that start a
  // quiz have their own limit per link.
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'House rules quiz agent',
        version: '1.4.3',
        description: 'Turns the house rules of a building into a scored quiz for guests.',
      },
      components: {
        securitySchemes: {
          staffKey: { type: 'http', scheme: 'bearer', description: 'STAFF_API_KEY from the .env file' },
          guestLink: { type: 'http', scheme: 'bearer', description: 'The part of the guest link after the #' },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs', staticCSP: true });

  app.setErrorHandler((error: FastifyError | Problem, request, reply) => {
    if (error instanceof Problem) {
      return reply.code(STATUS_OF[error.code]).send({ error: { code: error.code, message: error.message } });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const [first] = error.validation;
      const message = `${first?.instancePath.replace(/^\//, '') || error.validationContext} ${first?.message}`;
      return reply.code(400).send({ error: { code: 'invalid_request', message } });
    }
    const status = error.statusCode ?? 500;
    if (status < 500) {
      const code = status === 429 ? 'too_many_requests' : 'invalid_request';
      return reply.code(status).send({ error: { code, message: error.message } });
    }
    // The caller learns nothing about the inside. The log has the full error.
    request.log.error({ err: error }, 'unexpected error');
    return reply.code(500).send({ error: { code: 'internal_error', message: 'Something went wrong on our side' } });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: 'There is nothing at this address' } }),
  );

  // Answers and results belong to one guest. No browser or proxy keeps a copy.
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/v1/')) reply.header('cache-control', 'no-store');
  });
  await app.register(guestRoutes({ db, attempts, questions, maxAttempts: config.maxAttempts, now }), { prefix: '/v1/guest' });
  const monitoring = {
    db,
    quizzes,
    rules,
    hasModels: config.models.length > 0,
    timeLimitMs: config.generationDeadlineMs,
    tracesUrl: () => langfuse?.tracesUrl() ?? null,
    langfuseProblem: () => langfuse?.problem() ?? null,
    gold: readGoldResult(),
    now,
  };
  const createLink = quizLinks({ db, quizzes, publicUrl: config.publicUrl, linkDays: config.linkDays, now });
  await app.register(
    staffRoutes({
      db,
      quizzes,
      questions,
      chain,
      readMonitoring: (days) => readMonitoring(monitoring, days),
      staffApiKey: config.staffApiKey,
      allowedRulesHosts: config.allowedRulesHosts,
      strategy: config.strategy,
      createLink,
      now,
    }),
    { prefix: '/v1/staff' },
  );
  await app.register(demoRoutes({ db, publicDemo: config.publicDemo, createLink }), { prefix: '/v1/demo' });

  app.get(
    '/health',
    {
      schema: {
        tags: ['Service'],
        summary: 'Is the service up, and can it use a model?',
        response: { 200: z.object({ status: z.literal('ok'), questionsFrom: z.enum(['models', 'templates only']) }) },
      },
    },
    async () => {
      db.prepare('SELECT 1').get();
      return { status: 'ok' as const, questionsFrom: config.models.length > 0 ? ('models' as const) : ('templates only' as const) };
    },
  );

  await app.register(serveStatic, { root: fileURLToPath(new URL('../web', import.meta.url)), serve: false });
  const pages: Record<string, string> = {
    '/': 'home.html',
    '/quiz': 'quiz.html',
    '/desk': 'desk.html',
    '/monitor': 'monitor.html',
    '/assets/styles.css': 'styles.css',
  };
  for (const font of ['jost', 'jost-italic', 'hanken-grotesk', 'space-mono']) {
    pages[`/assets/${font}.woff2`] = `fonts/${font}.woff2`;
  }
  for (const script of ['home', 'quiz', 'desk', 'guests', 'monitor', 'staff', 'shared']) {
    pages[`/assets/${script}.js`] = `dist/web/${script}.js`;
  }
  for (const [path, file] of Object.entries(pages)) {
    app.get(path, { schema: { hide: true } }, (_request, reply) => reply.sendFile(file));
  }

  // Prepare every building at start, so nobody waits later and a wrong address shows up in the log
  // now. One after the other: free model plans have a limit per minute.
  app.addHook('onListen', async () => {
    for (const building of listBuildings(db)) {
      try {
        const { origin } = await quizzes.current(building);
        app.log.info({ building: building.id, origin }, 'quiz ready');
      } catch (error) {
        app.log.warn({ building: building.id, reason: error instanceof Error ? error.message : error }, 'no quiz for this building');
      }
    }
  });

  return app;
}
