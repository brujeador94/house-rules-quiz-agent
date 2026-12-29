import { generateQuiz, type GenerateDeps, type QuizRequest } from '../agent/generate-quiz.ts';
import { NotEnoughRulesError } from '../agent/plan.ts';
import { PROMPT_VERSION } from '../agent/prompts.ts';
import type { RunTrace } from '../agent/trace.ts';
import type { GuestHistory } from '../domain/history.ts';
import { Problem } from '../domain/problem.ts';
import type { Strategy } from '../domain/quiz.ts';
import { RulesUnavailableError } from '../rules/fetch-rules.ts';
import type { LoadedRules, RulesSource } from '../rules/rules-source.ts';
import { latestSnapshot, type Building } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { findSharedQuiz, insertQuiz, type Quiz } from '../store/quizzes.ts';
import { missRatesByRule } from '../store/reports.ts';

export interface QuizService {
  /** The quiz new guests get now, or null. Only reads. */
  find(building: Building): Quiz | null;
  /** The same, but writes the quiz first if there is none for the current version of the page. */
  current(building: Building): Promise<Quiz>;
  /** Writes a new shared quiz. Guests who already started keep the one they have. */
  renew(building: Building, strategy: Strategy): Promise<Quiz>;
  /** A quiz for one guest, without the rules that guest already knows. */
  forRetake(building: Building, invitationId: string, history: GuestHistory): Promise<Quiz>;
}

export function createQuizService(deps: {
  db: Database;
  rules: RulesSource;
  generation: GenerateDeps;
  questionsPerQuiz: number;
  strategy: Strategy;
  now: () => Date;
  onGenerated: (quiz: Quiz, building: Building, trace: RunTrace) => void;
}): QuizService {
  const { db, rules, generation, questionsPerQuiz, now, onGenerated } = deps;
  const running = new Map<string, Promise<Quiz>>();

  /** Two requests for the same quiz at the same moment share one generation. */
  function once(key: string, work: () => Promise<Quiz>): Promise<Quiz> {
    const existing = running.get(key);
    if (existing) return existing;
    const started = work().finally(() => running.delete(key));
    running.set(key, started);
    return started;
  }

  async function create(
    building: Building,
    audience: Quiz['audience'],
    { house, snapshot }: LoadedRules,
    options: Pick<QuizRequest, 'strategy' | 'exclude' | 'askFirst'>,
  ): Promise<Quiz> {
    const { trace, ...generated } = await generateQuiz(
      { house, questionCount: questionsPerQuiz, missRates: missRatesByRule(db, building.id), ...options },
      generation,
    );
    const quiz = insertQuiz(
      db,
      {
        ...generated,
        buildingId: building.id,
        snapshotId: snapshot.id,
        audience,
        strategy: options.strategy,
        promptVersion: PROMPT_VERSION,
      },
      now(),
    );
    onGenerated(quiz, building, trace);
    return quiz;
  }

  /** A quiz from before there was a model key is worth replacing as soon as there is one. */
  const isGoodEnough = (quiz: Quiz): boolean => quiz.report.modelsAvailable || generation.chain.models.length === 0;

  return {
    find(building) {
      const snapshot = latestSnapshot(db, building.id);
      return (snapshot && findSharedQuiz(db, building.id, snapshot.sha256)) ?? null;
    },

    current: (building) =>
      explained(async () => {
        const loaded = await rules.load(building);
        const quiz = findSharedQuiz(db, building.id, loaded.snapshot.sha256);
        if (quiz && isGoodEnough(quiz)) return quiz;
        return once(`shared:${building.id}`, () => create(building, 'shared', loaded, { strategy: deps.strategy }));
      }),

    renew: (building, strategy) =>
      explained(async () => {
        const loaded = await rules.load(building, { fresh: true });
        return once(`renew:${building.id}:${strategy}`, () => create(building, 'shared', loaded, { strategy }));
      }),

    forRetake: (building, invitationId, history) =>
      explained(async () => {
        const loaded = await rules.load(building);
        return once(`retake:${invitationId}`, () =>
          create(building, 'retake', loaded, {
            strategy: deps.strategy,
            exclude: history.known,
            askFirst: new Set(history.toGoOver.map((rule) => rule.key)),
          }),
        );
      }),
  };
}

/** Turns what can go wrong with a rules page into a message for the caller. */
export async function explained<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RulesUnavailableError) throw new Problem('rules_unavailable', error.message);
    if (error instanceof NotEnoughRulesError) throw new Problem('not_enough_rules', error.message);
    throw error;
  }
}
