import { randomUUID } from 'node:crypto';
import type { HouseRules, Question, QuestionDraft, QuestionOrigin, Rule, Slot } from '../domain/quiz.ts';
import { weightAt } from '../domain/scoring.ts';
import type { CallDetails, ModelChain } from '../llm/chain.ts';
import type { ModelRef } from '../llm/client.ts';
import { checkBlind, correctIds, toOptions } from './check.ts';
import { findProblems, type Finding, type Reason } from './guardrails.ts';
import { groupRisk, type PlanInput } from './plan.ts';
import {
  writerMessage,
  writerTokenBudget,
  WRITER_SYSTEM,
  WRITTEN_QUESTION,
  type Correction,
  type QuestionToCheck,
} from './prompts.ts';
import type { Random } from './random.ts';
import { replyForm } from './reply-form.ts';
import { fillInTheBlank, writeFromTemplate } from './template-writer.ts';
import type { Notes } from './trace.ts';

/**
 * The work inside the steps of the quiz workflow, as plain functions. Their order is in
 * src/mastra/workflows/write-quiz.ts.
 */

/** What one run needs in every step. It holds the keys of the models, so it never becomes step data. */
export interface QuizRun {
  house: HouseRules;
  /** Rules a returning guest got wrong. They must be asked again. */
  mustAsk: ReadonlySet<string>;
  chain: ModelChain;
  deadline: AbortSignal;
  random: Random;
  report: GenerationReport;
  notes: Notes;
  /** Wrote the current questions, so another model should check them. */
  writer: ModelRef | undefined;
}

export interface QuizRequest extends Omit<PlanInput, 'rules'> {
  house: HouseRules;
}

/** What travels from step to step. */
export interface Progress {
  round: number;
  slots: Slot[];
  /** Good rules that got no slot. Templates may use them. */
  spare: Rule[];
  /** Slots that still need a question. */
  open: Slot[];
  accepted: QuestionToCheck[];
  corrections: Correction[];
  /** No model answers, so there is no point in another round. */
  stopped: boolean;
}

export type Drafts = Array<{ slot: number; draft: QuestionDraft }>;
export type WrittenQuestion = QuestionToCheck & { origin: QuestionOrigin };

export interface Rejection {
  round: number;
  slot: number;
  question: string | null;
  /** For counting. The sentences are in problems. */
  reasons: Reason[];
  problems: string[];
}

/** Stored with the quiz, so anyone can see later how it was made. */
export interface GenerationReport {
  runId: string;
  /** False when the app had no model key at that moment. */
  modelsAvailable: boolean;
  writers: string[];
  checkers: string[];
  /** False when a model had to check its own work. Null when no model question got that far. */
  independentCheck: boolean | null;
  acceptedFromModel: number;
  /** How many of them passed every check without a second try. */
  acceptedAtOnce: number;
  filledFromTemplate: number;
  rejections: Rejection[];
  /** Why no more model questions came, if that happened. */
  stoppedBecause: string | null;
  durationMs: number;
}

const NO_QUESTION: Finding = { reason: 'no_reply', message: 'No usable question came back.' };
const NO_VERDICT: Finding = { reason: 'no_reply', message: 'The checker did not answer this question.' };

/** Step 2. */
export async function writeQuestions(
  run: QuizRun,
  { open: slots, corrections }: Progress,
  onCall: (call: CallDetails) => void,
): Promise<Drafts> {
  const { house, chain, deadline, report } = run;
  const form = replyForm(slots, ({ kind }) => WRITTEN_QUESTION[kind]);
  const { data, model } = await chain.ask(
    {
      runId: report.runId,
      purpose: corrections.length > 0 ? 'rewrite' : 'write',
      system: WRITER_SYSTEM,
      user: writerMessage(house, slots, corrections),
      schemaName: 'quiz_questions',
      askFor: form.askFor,
      accept: form.accept,
      maxOutputTokens: writerTokenBudget(slots.length),
      onCall,
    },
    deadline,
  );
  report.writers.push(nameOf(model));
  run.writer = model;

  return form.read(data).map(({ slot, fields }) => {
    const { question, ...answers } = fields;
    const answersOf = (kind: 'correct' | 'wrong'): string[] =>
      Object.entries(answers).flatMap(([field, text]) => (field.startsWith(kind) ? [text.trim()] : []));
    return { slot: slot.slot, draft: { prompt: question.trim(), correct: answersOf('correct'), wrong: answersOf('wrong') } };
  });
}

/** Step 3. */
export function inspectDrafts(
  { round, open, accepted }: Progress,
  drafts: Drafts,
  random: Random,
): { candidates: QuestionToCheck[]; rejected: Rejection[] } {
  const candidates: QuestionToCheck[] = [];
  const rejected: Rejection[] = [];
  for (const slot of open) {
    const draft = drafts.find((item) => item.slot === slot.slot)?.draft;
    const others = [...accepted, ...candidates].map((question) => question.draft);
    const findings = draft ? findProblems(draft, slot, others) : [NO_QUESTION];
    if (draft && findings.length === 0) candidates.push({ slot, draft, options: toOptions(draft, random) });
    else rejected.push(toRejection(round, slot, draft, findings));
  }
  return { candidates, rejected };
}

/** Step 4. */
export async function checkQuestions(
  { house, chain, deadline, report, writer }: QuizRun,
  candidates: readonly QuestionToCheck[],
  round: number,
  onCall: (call: CallDetails) => void,
): Promise<{ confirmed: QuestionToCheck[]; rejected: Rejection[] }> {
  const check = await checkBlind({ house, questions: candidates, writer, runId: report.runId }, chain, deadline, onCall);
  report.checkers.push(nameOf(check.model));
  report.independentCheck = report.independentCheck !== false && check.model !== writer;
  const confirmed: QuestionToCheck[] = [];
  const rejected: Rejection[] = [];
  for (const candidate of candidates) {
    const verdict = check.verdicts.get(candidate.slot.slot) ?? NO_VERDICT;
    if (verdict === 'confirmed') confirmed.push(candidate);
    else rejected.push(toRejection(round, candidate.slot, candidate.draft, [verdict]));
  }
  return { confirmed, rejected };
}

function toRejection(round: number, slot: Slot, draft: QuestionDraft | undefined, findings: readonly Finding[]): Rejection {
  return {
    round,
    slot: slot.slot,
    question: draft?.prompt ?? null,
    reasons: [...new Set(findings.map(({ reason }) => reason))],
    problems: findings.map(({ message }) => message),
  };
}

export function describeRejections({ rejected }: { rejected: readonly Rejection[] }): { output: unknown; warning: string | null } {
  const reasons = rejected.map(({ question, problems }) => `"${question ?? 'No question'}" ${problems.join(' ')}`);
  return { output: { rejected }, warning: reasons.length > 0 ? `${reasons.length} rejected. ${reasons.join(' ')}` : null };
}

export const toLine = ({ slot, kind, rules }: Slot): string => `${slot} ${kind}: ${rules.map((rule) => rule.text).join(' + ')}`;

/** Step 5. */
export function fillFromTemplates(
  { house, random, mustAsk }: QuizRun,
  slots: readonly Slot[],
  spare: readonly Rule[],
): QuestionToCheck[] {
  const reserve = [...spare];
  /** A rule without a number makes a weak template. Prefer one with a number on the same topic. */
  const strongest = (slot: Slot): Slot => {
    const [rule] = slot.rules;
    if (slot.kind === 'multiple' || !rule || mustAsk.has(rule.key) || fillInTheBlank(rule, random)) return slot;
    const index = reserve.findIndex((other) => other.section === rule.section && fillInTheBlank(other, random));
    return index < 0 ? slot : { ...slot, rules: reserve.splice(index, 1) };
  };

  const filled: QuestionToCheck[] = [];
  for (const slot of slots) {
    let current: Slot | undefined = strongest(slot);
    while (current) {
      const draft = writeFromTemplate(current, house.rules, random);
      // Same checks as for a model. A rule with a link in it, for example, stops here.
      if (draft && findProblems(draft, current).length === 0) {
        filled.push({ slot: current, draft, options: toOptions(draft, random) });
        break;
      }
      // This rule is no good for a template. Ask about the next best rule instead.
      const next = reserve.shift();
      current = next ? { slot: slot.slot, kind: 'single', rules: [next] } : undefined;
    }
  }
  return filled;
}

/** Step 6. Fixes order, weights and answer key. From here on nothing about a question changes. */
export function freeze(questions: readonly WrittenQuestion[]): Question[] {
  return [...questions]
    .sort((a, b) => groupRisk(a.slot.rules) - groupRisk(b.slot.rules))
    .map(({ slot, draft, options, origin }, index) => ({
      id: randomUUID(),
      position: index + 1,
      weight: weightAt(index + 1),
      kind: slot.kind,
      prompt: draft.prompt,
      options,
      correctOptionIds: correctIds(options, draft),
      section: slot.rules[0]?.section ?? 'House rules',
      rules: slot.rules.map(({ key, text }) => ({ key, text })),
      origin,
    }));
}

function nameOf(model: ModelRef): string {
  return `${model.provider}:${model.model}`;
}
