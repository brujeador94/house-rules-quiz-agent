import type { Question } from './quiz.ts';
import { POINTS_PER_QUESTION } from './scoring.ts';

export interface AnsweredQuestion {
  question: Question;
  score: number;
}

export interface GuestHistory {
  /** Rules the guest has answered fully right at least once. Never asked again. */
  known: Set<string>;
  /** Rules the guest was asked about and never got fully right. The front desk goes over these. */
  toGoOver: Array<{ key: string; section: string; rule: string }>;
}

/** What one guest knows after all finished attempts together. */
export function summariseHistory(answers: readonly AnsweredQuestion[]): GuestHistory {
  const known = new Set<string>();
  for (const { question, score } of answers) {
    if (score === POINTS_PER_QUESTION) question.rules.forEach((rule) => known.add(rule.key));
  }
  const toGoOver = new Map<string, GuestHistory['toGoOver'][number]>();
  for (const { question } of answers) {
    for (const { key, text } of question.rules) {
      if (!known.has(key)) toGoOver.set(key, { key, section: question.section, rule: text });
    }
  }
  return { known, toGoOver: [...toGoOver.values()] };
}
