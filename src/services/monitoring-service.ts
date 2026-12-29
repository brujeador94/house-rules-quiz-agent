import { alertsFor } from '../domain/alerts.ts';
import type { MonitoringReply } from '../http/contracts.ts';
import type { RulesSource } from '../rules/rules-source.ts';
import { listBuildings } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { countRuleQuestions, listCallFigures, listGuestFigures, listQuizRuns, type CallFigures, type QuizRun } from '../store/monitoring.ts';
import { listCalls } from '../store/reports.ts';
import type { GoldResult } from './gold-result.ts';
import type { QuizService } from './quiz-service.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const RUNS_TO_SHOW = 12;
const QUIZZES_FOR_FIRST_TRY = 10;

/** Everything the dashboard shows, for the last days. Alerts always look at right now. */
export function readMonitoring(
  deps: {
    db: Database;
    quizzes: QuizService;
    rules: RulesSource;
    hasModels: boolean;
    timeLimitMs: number;
    tracesUrl: () => string | null;
    langfuseProblem: () => string | null;
    gold: GoldResult | null;
    now: () => Date;
  },
  days: number,
): MonitoringReply {
  const { db, quizzes, rules, hasModels } = deps;
  const now = deps.now();
  const since = new Date(now.getTime() - days * DAY_MS);
  const buildings = listBuildings(db);
  const nameOf = (id: string): string => buildings.find((building) => building.id === id)?.name ?? id;
  const runs = listQuizRuns(db, since);
  const calls = listCallFigures(db, since);
  const guests = new Map(listGuestFigures(db, since).map((figures) => [figures.buildingId, figures]));
  const seconds = runs.filter((run) => run.report.modelsAvailable).map((run) => run.report.durationMs / 1000);
  const timeLimitSeconds = deps.timeLimitMs / 1000;

  return {
    days,
    checkedAt: now.toISOString(),
    alerts: alertsFor({
      hasModels,
      timeLimitSeconds,
      quizzes: buildings.flatMap((building) => {
        const quiz = quizzes.find(building);
        if (!quiz) return [];
        const { origin, report } = quiz;
        return { building: nameOf(building.id), origin, independentCheck: report.independentCheck, seconds: report.durationMs / 1000 };
      }),
      pagesDown: rules.problems().map(({ buildingId, reason, readAt }) => ({ building: nameOf(buildingId), reason, readAt })),
      lastCalls: listCalls(db, 20),
      firstTry: firstTry(listQuizRuns(db, new Date(0)).slice(0, QUIZZES_FOR_FIRST_TRY)),
      langfuseProblem: deps.langfuseProblem(),
    }),
    questions: {
      fromModel: sum(runs, (run) => run.report.acceptedFromModel),
      fromTemplate: sum(runs, (run) => run.report.filledFromTemplate),
      firstTry: firstTry(runs),
      rejections: count(runs.flatMap((run) => run.report.rejections.flatMap(({ reasons }) => reasons ?? []))).map(([reason, times]) => ({
        reason,
        times,
      })),
    },
    perDay: lastDays(now, days).map((day) => {
      const ofDay = runs.filter((run) => run.createdAt.startsWith(day));
      return {
        day,
        fromModel: sum(ofDay, (run) => run.report.acceptedFromModel),
        fromTemplate: sum(ofDay, (run) => run.report.filledFromTemplate),
      };
    }),
    timing: { quizzes: seconds.length, medianSeconds: percentile(seconds, 0.5), p95Seconds: percentile(seconds, 0.95), limitSeconds: timeLimitSeconds },
    models: byModel(calls),
    runs: runs.slice(0, RUNS_TO_SHOW).map((run) => toLine(run, nameOf(run.buildingId))),
    buildings: buildings.map(({ id }) => {
      const { links = 0, finished = 0, passed = 0, averageScore = null, toExplain = 0, explained = 0 } = guests.get(id) ?? {};
      return { id, name: nameOf(id), links, finished, passed, averageScore, toExplain, explained };
    }),
    asked: countRuleQuestions(db, since),
    gold: deps.gold,
    tracesUrl: deps.tracesUrl(),
  };
}

/** Of the questions that got a verdict in the first round, how many were good at once. */
function firstTry(runs: readonly QuizRun[]): { checked: number; accepted: number } {
  const accepted = sum(runs, (run) => run.report.acceptedAtOnce ?? 0);
  const rejected = sum(runs, (run) => run.report.rejections.filter(({ round }) => round === 1).length);
  return { checked: accepted + rejected, accepted };
}

function byModel(calls: readonly CallFigures[]): MonitoringReply['models'] {
  return Object.entries(Object.groupBy(calls, (call) => `${call.provider}:${call.model}`))
    .map(([model, list = []]) => {
      const seconds = list.filter((call) => call.outcome === 'ok').map((call) => call.latencyMs / 1000);
      return {
        model,
        calls: list.length,
        failures: count(list.filter((call) => call.outcome !== 'ok').map((call) => call.outcome)).map(([outcome, times]) => ({ outcome, times })),
        medianSeconds: percentile(seconds, 0.5),
        p95Seconds: percentile(seconds, 0.95),
        tokensIn: sum(list, (call) => call.inputTokens),
        tokensOut: sum(list, (call) => call.outputTokens),
      };
    })
    .sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));
}

function toLine(run: QuizRun, building: string): MonitoringReply['runs'][number] {
  const { report } = run;
  return {
    runId: run.runId,
    createdAt: run.createdAt,
    building,
    audience: run.audience,
    strategy: run.strategy,
    fromModel: report.acceptedFromModel,
    fromTemplate: report.filledFromTemplate,
    rejected: report.rejections.length,
    seconds: Math.round(report.durationMs / 100) / 10,
    tokens: run.tokens,
    writers: [...new Set(report.writers)],
    checkers: [...new Set(report.checkers)],
    stoppedBecause: report.stoppedBecause,
  };
}

function lastDays(now: Date, days: number): string[] {
  return Array.from({ length: days }, (_, index) => new Date(now.getTime() - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10));
}

function sum<T>(items: readonly T[], valueOf: (item: T) => number): number {
  return items.reduce((total, item) => total + valueOf(item), 0);
}

/** Most frequent first. */
function count(items: readonly string[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/** The value that this share of all values does not exceed. Rounded to one decimal. */
export function percentile(values: readonly number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round((sorted[Math.ceil(share * sorted.length) - 1] ?? 0) * 10) / 10;
}
