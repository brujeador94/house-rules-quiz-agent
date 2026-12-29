import { z } from 'zod';
import { MAX_QUESTIONS, MIN_QUESTIONS, STRATEGIES } from './domain/quiz.ts';
import { POINTS_PER_QUESTION } from './domain/scoring.ts';
import type { ModelRef } from './llm/client.ts';
import type { LangfuseSettings } from './observability/langfuse.ts';

/** All speak the OpenAI chat format. Small differences are in src/llm/client.ts. */
const PROVIDERS = {
  groq: { baseUrl: 'https://api.groq.com/openai/v1', needs: 'GROQ_API_KEY' },
  cohere: { baseUrl: 'https://api.cohere.ai/compatibility/v1', needs: 'COHERE_API_KEY' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', needs: 'OPENROUTER_API_KEY' },
  // A model on your own machine, for example with Ollama or llama.cpp. It needs an address, no key.
  local: { baseUrl: null, needs: 'LOCAL_MODEL_URL' },
} as const;

const commaList = z.string().transform((text) => text.split(',').map((item) => item.trim()).filter(Boolean));

const buildings = commaList.transform((items, context) =>
  items.map((item) => {
    const [, id, rulesUrl] = /^([a-z0-9-]+)=(\S+)$/.exec(item) ?? [];
    if (!id || !rulesUrl) {
      context.addIssue({ code: 'custom', message: `"${item}" must look like building-id=https://address/of/rules.md` });
      return z.NEVER;
    }
    return { id, rulesUrl };
  }),
);

const Environment = z.object({
  STAFF_API_KEY: z.string({ error: 'is missing. Run "npm run setup" to create one' }).min(24, 'needs at least 24 characters'),
  HOUSE_RULES: buildings.default([]),
  RULES_ALLOWED_HOSTS: commaList.default([
    'raw.githubusercontent.com',
    'gist.githubusercontent.com',
    'github.com',
    'gist.github.com',
  ]),

  GROQ_API_KEY: z.string().optional(),
  COHERE_API_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  LOCAL_MODEL_URL: z.url().optional(),
  // The first one writes and the second one checks, so the second opinion comes from another company.
  // When one company is down, two models of different makes are still left.
  LLM_CHAIN: commaList.default([
    'groq:openai/gpt-oss-120b',
    'cohere:command-a-03-2025',
    'groq:openai/gpt-oss-20b',
    'openrouter:openrouter/free',
  ]),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  GENERATION_DEADLINE_MS: z.coerce.number().int().min(1_000).max(120_000).default(40_000),

  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  LANGFUSE_BASE_URL: z.url().default('https://cloud.langfuse.com'),

  QUESTIONS_PER_QUIZ: z.coerce.number().int().min(MIN_QUESTIONS).max(MAX_QUESTIONS).default(6),
  QUIZ_STRATEGY: z.enum(STRATEGIES).default('by_risk'),
  PASS_SCORE: z.coerce.number().min(0).max(POINTS_PER_QUESTION).default(3),
  MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  LINK_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  PUBLIC_URL: z.url().optional(),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  PUBLIC_DEMO: z.enum(['true', 'false']).default('false'),
  DATABASE_PATH: z.string().default('./data/quiz.db'),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
});

/** A test compares these with .env.example, so the example never falls behind. */
export const SETTING_NAMES = Object.keys(Environment.shape);

export interface Config {
  staffApiKey: string;
  buildings: Array<{ id: string; rulesUrl: string }>;
  allowedRulesHosts: string[];
  models: ModelRef[];
  /** Models in the chain that have no key, or no address if they are local. Reported at start, then ignored. */
  modelsWithoutKey: string[];
  modelTimeoutMs: number;
  generationDeadlineMs: number;
  /** Null without keys. Then nothing is sent anywhere. */
  langfuse: LangfuseSettings | null;
  questionsPerQuiz: number;
  strategy: (typeof STRATEGIES)[number];
  passScore: number;
  maxAttempts: number;
  linkDays: number;
  host: string;
  port: number;
  publicUrl: string;
  /** True behind a reverse proxy, so the rate limit counts guests and not the proxy. */
  trustProxy: boolean;
  /** True lets everybody take the quiz from the start page, as a test guest. */
  publicDemo: boolean;
  databasePath: string;
  logLevel: string;
}

function isProvider(name: string): name is keyof typeof PROVIDERS {
  return Object.hasOwn(PROVIDERS, name);
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Reads and checks every setting once, at start. A wrong setting stops the app with a clear message. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  // "GROQ_API_KEY=" in a .env file means "not set".
  const filled = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()));
  const parsed = Environment.safeParse(filled);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => `  ${issue.path.join('.')} ${issue.message}`);
    throw new ConfigError(`Settings are not valid:\n${lines.join('\n')}`);
  }
  const e = parsed.data;

  const models: ModelRef[] = [];
  const modelsWithoutKey: string[] = [];
  for (const entry of e.LLM_CHAIN) {
    // Only the first colon separates. Model names can hold one too: z-ai/glm-5.3:free
    const [, name = '', model = ''] = /^([^:]+):(.+)$/.exec(entry) ?? [];
    if (!isProvider(name)) {
      throw new ConfigError(`LLM_CHAIN: "${entry}" must start with ${Object.keys(PROVIDERS).join(': or ')}:`);
    }
    const { baseUrl, needs } = PROVIDERS[name];
    const value = e[needs];
    if (!value) modelsWithoutKey.push(entry);
    else if (baseUrl === null) models.push({ provider: name, model, baseUrl: value.replace(/\/$/, ''), apiKey: 'none' });
    else models.push({ provider: name, model, baseUrl, apiKey: value });
  }

  const { LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey } = e;
  if (Boolean(publicKey) !== Boolean(secretKey)) {
    throw new ConfigError('LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY belong together. Set both or none.');
  }

  return {
    staffApiKey: e.STAFF_API_KEY,
    buildings: e.HOUSE_RULES,
    allowedRulesHosts: e.RULES_ALLOWED_HOSTS,
    models,
    modelsWithoutKey,
    modelTimeoutMs: e.LLM_TIMEOUT_MS,
    generationDeadlineMs: e.GENERATION_DEADLINE_MS,
    langfuse: publicKey && secretKey ? { publicKey, secretKey, baseUrl: e.LANGFUSE_BASE_URL.replace(/\/$/, '') } : null,
    questionsPerQuiz: e.QUESTIONS_PER_QUIZ,
    strategy: e.QUIZ_STRATEGY,
    passScore: e.PASS_SCORE,
    maxAttempts: e.MAX_ATTEMPTS,
    linkDays: e.LINK_DAYS,
    host: e.HOST,
    port: e.PORT,
    publicUrl: (e.PUBLIC_URL ?? `http://localhost:${e.PORT}`).replace(/\/$/, ''),
    trustProxy: e.TRUST_PROXY === 'true',
    publicDemo: e.PUBLIC_DEMO === 'true',
    databasePath: e.DATABASE_PATH,
    logLevel: e.LOG_LEVEL,
  };
}
