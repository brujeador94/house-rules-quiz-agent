import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { HouseRules, QuestionDraft, Rule, Slot } from '../src/domain/quiz.ts';
import { parseRules } from '../src/rules/parse-rules.ts';

/**
 * The gold set: questions about three buildings with a known verdict. See gold/README.md.
 * The scripts and a test read it with these functions.
 */

export const GOLD_FOLDER = new URL('../gold/', import.meta.url);
const LABELS = new URL('labels.json', GOLD_FOLDER);

export type Label = 'good' | 'bad';

const GoldFile = z.strictObject({
  building: z.string(),
  page: z.string(),
  /** Never used to improve a prompt or the code. Only to see if they work on a page they do not know. */
  heldOut: z.boolean(),
  /** The rules a person finds costly to get wrong. The planner should pick from these. */
  costly: z.array(z.string()),
  questions: z.array(
    z.strictObject({
      id: z.string(),
      /** The start of each rule that the question is about. */
      rules: z.array(z.string()).min(1).max(2),
      question: z.string(),
      correct: z.array(z.string()),
      wrong: z.array(z.string()),
      label: z.enum(['good', 'bad']),
      defect: z.string().optional(),
      why: z.string(),
    }),
  ),
  asks: z.array(
    z.strictObject({
      id: z.string(),
      question: z.string(),
      /** An answer must name one of these rules. Empty = the page does not say it. */
      expect: z.array(z.string()),
    }),
  ),
});

const Labels = z.strictObject({ reviewer: z.string(), labels: z.record(z.string(), z.enum(['good', 'bad'])) });
export type Labels = z.infer<typeof Labels>;

export interface GoldQuestion {
  id: string;
  slot: Slot;
  draft: QuestionDraft;
  /** By the reviewer if there is one, else the draft. */
  label: Label;
  draftLabel: Label;
  defect: string | null;
  why: string;
}

export interface GoldAsk {
  id: string;
  question: string;
  expect: Rule[];
}

export interface GoldSet {
  building: string;
  heldOut: boolean;
  house: HouseRules;
  costly: Rule[];
  questions: GoldQuestion[];
  asks: GoldAsk[];
}

export function readLabels(): Labels | null {
  return existsSync(LABELS) ? Labels.parse(JSON.parse(readFileSync(LABELS, 'utf8'))) : null;
}

export const LABELS_FILE = LABELS;

/** Buildings in development first, the held-out one last. */
export function loadGoldSets(labels = readLabels()): GoldSet[] {
  return readdirSync(GOLD_FOLDER)
    .filter((name) => name.endsWith('.json') && name !== 'labels.json' && name !== 'last-run.json')
    .map((name) => {
      const file = GoldFile.parse(JSON.parse(readFileSync(new URL(name, GOLD_FOLDER), 'utf8')));
      const house = parseRules(readFileSync(new URL(file.page, GOLD_FOLDER), 'utf8'));
      const ruleThat = (start: string): Rule => {
        const [rule, ...others] = house.rules.filter(({ text }) => text.startsWith(start));
        if (!rule || others.length > 0) throw new Error(`${name}: ${rule ? 'several rules start' : 'no rule starts'} with "${start}"`);
        return rule;
      };
      return {
        building: file.building,
        heldOut: file.heldOut,
        house,
        costly: file.costly.map(ruleThat),
        questions: file.questions.map((item, index) => ({
          id: item.id,
          slot: { slot: index + 1, kind: item.rules.length === 2 ? ('multiple' as const) : ('single' as const), rules: item.rules.map(ruleThat) },
          draft: { prompt: item.question, correct: item.correct, wrong: item.wrong },
          label: labels?.labels[item.id] ?? item.label,
          draftLabel: item.label,
          defect: item.defect ?? null,
          why: item.why,
        })),
        asks: file.asks.map((item) => ({ id: item.id, question: item.question, expect: item.expect.map(ruleThat) })),
      };
    })
    .sort((a, b) => Number(a.heldOut) - Number(b.heldOut) || a.building.localeCompare(b.building));
}
