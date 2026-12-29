/** The words the whole project uses. */

/** One self-contained statement from the house rules. */
export interface Rule {
  /** Position in the document: R01, R02, ... Used to talk to the model about a rule. */
  id: string;
  /** Hash of the text. Stays the same when other parts of the page change. */
  key: string;
  section: string;
  /** Exact wording from the page, without Markdown marks. */
  text: string;
  /** How much it costs a guest to get this wrong. Higher is worse. */
  risk: number;
}

export interface HouseRules {
  buildingName: string;
  rules: Rule[];
}

export const STRATEGIES = ['by_risk', 'by_section', 'by_past_mistakes'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export type QuestionKind = 'single' | 'multiple';

/** 'model' = written by an LLM and checked. 'template' = built by code from the rule itself. */
export type QuestionOrigin = 'model' | 'template';

/** The planner's order for one question: which rules it must test and how. */
export interface Slot {
  slot: number;
  kind: QuestionKind;
  rules: Rule[];
}

/** A question before it gets a position and a weight. Both writers produce this shape. */
export interface QuestionDraft {
  prompt: string;
  correct: string[];
  wrong: string[];
}

export interface Option {
  id: string;
  text: string;
}

/** A published question. Never changes after it is stored. */
export interface Question {
  id: string;
  position: number;
  weight: number;
  kind: QuestionKind;
  prompt: string;
  options: Option[];
  correctOptionIds: string[];
  section: string;
  /** The rules it tests, as written on the page. Shown to the guest after the quiz. */
  rules: RuleRef[];
  origin: QuestionOrigin;
}

export interface RuleRef {
  key: string;
  text: string;
}

export function optionTexts(question: Question, ids: readonly string[]): string[] {
  return question.options.filter((option) => ids.includes(option.id)).map((option) => option.text);
}

export function ruleText(question: Question): string {
  return question.rules.map((rule) => rule.text).join(' ');
}

export const OPTIONS_PER_QUESTION = 4;
export const MIN_QUESTIONS = 5;
export const MAX_QUESTIONS = 8;
/**
 * A multiple-answer question has exactly two correct options. With three, any three picks would
 * already hit two of them, so a guest who guesses would score at least 2.67 of 4.
 */
export const CORRECT_IN_MULTIPLE = 2;
