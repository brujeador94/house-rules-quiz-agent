import { CORRECT_IN_MULTIPLE, MAX_QUESTIONS, MIN_QUESTIONS, type Rule, type Slot, type Strategy } from '../domain/quiz.ts';

/**
 * Step 1 of the agent: decide WHAT to ask. This is code, not a model, so the choice can be
 * explained and tested. The model only decides how to word it.
 */

export interface PlanInput {
  rules: readonly Rule[];
  questionCount: number;
  strategy: Strategy;
  /** Rule keys this guest already answered right. Never asked again. */
  exclude?: ReadonlySet<string>;
  /** Rule keys to ask first: what this guest got wrong last time. */
  askFirst?: ReadonlySet<string>;
  /** Share of guests who missed each rule, from 0 to 1. Used by the by_past_mistakes strategy. */
  missRates?: ReadonlyMap<string, number>;
}

export interface QuizPlan {
  slots: Slot[];
  /** Good rules that got no slot, best first. Used when a slot cannot be filled. */
  spare: Rule[];
}

export class NotEnoughRulesError extends Error {
  override name = 'NotEnoughRulesError';
}

export function planQuiz(input: PlanInput): QuizPlan {
  const count = Math.min(MAX_QUESTIONS, Math.max(MIN_QUESTIONS, input.questionCount));
  const candidates = input.rules.filter((rule) => !input.exclude?.has(rule.key));
  const ranked = rank(candidates, input);

  const pairCount = Math.floor(count / 3);
  const used = new Set<string>();
  const take = (rule: Rule): Rule => {
    used.add(rule.key);
    return rule;
  };

  const groups: Rule[][] = [];

  // Single-answer questions first: the best rules, one per section while sections last.
  const sections = new Set<string>();
  for (const onePerSection of [true, false]) {
    for (const rule of ranked) {
      if (groups.length === count - pairCount) break;
      if (used.has(rule.key) || (onePerSection && sections.has(rule.section))) continue;
      sections.add(rule.section);
      groups.push([take(rule)]);
    }
  }

  // Then the multiple-answer questions: two rules about the same topic.
  for (const rule of ranked) {
    if (groups.length === count) break;
    if (used.has(rule.key)) continue;
    const partner = ranked.find((other) => other !== rule && !used.has(other.key) && other.section === rule.section);
    if (partner) groups.push([take(rule), take(partner)]);
  }

  // Small pages can run out of pairs. Fill the rest with single questions.
  for (const rule of ranked) {
    if (groups.length === count) break;
    if (!used.has(rule.key)) groups.push([take(rule)]);
  }

  if (groups.length < MIN_QUESTIONS) {
    throw new NotEnoughRulesError(
      `The page has ${candidates.length} usable rules. A quiz needs at least ${MIN_QUESTIONS} questions.`,
    );
  }

  // Weights grow 10% per question, so the order matters: the costliest mistake goes last.
  groups.sort((a, b) => groupRisk(a) - groupRisk(b));
  return {
    slots: groups.map((rules, index) => ({
      slot: index + 1,
      kind: rules.length === CORRECT_IN_MULTIPLE ? 'multiple' : 'single',
      rules,
    })),
    spare: ranked.filter((rule) => !used.has(rule.key)),
  };
}

export function groupRisk(rules: readonly Rule[]): number {
  return Math.max(...rules.map((rule) => rule.risk));
}

function rank(rules: readonly Rule[], input: PlanInput): Rule[] {
  const byRisk = [...rules].sort((a, b) => b.risk - a.risk);
  const byStrategy = STRATEGY_ORDER[input.strategy](byRisk, input);
  const first = byStrategy.filter((rule) => input.askFirst?.has(rule.key));
  const rest = byStrategy.filter((rule) => !input.askFirst?.has(rule.key));
  return [...first, ...rest];
}

const STRATEGY_ORDER: Record<Strategy, (byRisk: Rule[], input: PlanInput) => Rule[]> = {
  /** What costs the guest most: money, safety, losing the stay. */
  by_risk: (byRisk) => byRisk,

  /** One rule from every section, then a second one from every section, and so on. */
  by_section: (byRisk, { rules }) => {
    const queues = new Map<string, Rule[]>();
    for (const { section } of rules) queues.set(section, []);
    for (const rule of byRisk) queues.get(rule.section)?.push(rule);
    const result: Rule[] = [];
    while (result.length < byRisk.length) {
      for (const queue of queues.values()) {
        const next = queue.shift();
        if (next) result.push(next);
      }
    }
    return result;
  },

  /** What earlier guests of this building missed most. Rules without history keep their risk order. */
  by_past_mistakes: (byRisk, { missRates }) =>
    [...byRisk].sort((a, b) => (missRates?.get(b.key) ?? 0) - (missRates?.get(a.key) ?? 0)),
};
