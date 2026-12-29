import { CORRECT_IN_MULTIPLE, OPTIONS_PER_QUESTION, type QuestionDraft, type Rule, type Slot } from '../domain/quiz.ts';
import { shuffle, type Random } from './random.ts';
import { findValues, nearbyValues, valueTokens, type Value } from './values.ts';

/**
 * The writer that needs no model. It is the last fallback, so a guest gets a quiz even when
 * every provider is down.
 *
 * Its questions are plain, but they are right by construction: the correct answer is the exact
 * text of the rule, and every wrong answer is a rule with one number changed.
 */

const BLANK = '____';
const MAX_STATEMENT_LENGTH = 170;

/** Returns null when the rules of the slot, or the page, do not offer enough material. */
export function writeFromTemplate(slot: Slot, allRules: readonly Rule[], random: Random): QuestionDraft | null {
  if (slot.kind === 'multiple') return pickTheTrueOnes(slot.rules, allRules, random);
  const [rule] = slot.rules;
  if (!rule) return null;
  return fillInTheBlank(rule, random) ?? pickTheTrueOnes([rule], allRules, random);
}

/** A blank tells the front desk more than a list of statements: the wrong answer is about the same rule. */
export function fillInTheBlank(rule: Rule, random: Random): QuestionDraft | null {
  // Prices and time ranges make the most useful questions.
  const values = findValues(rule.text).sort((a, b) => usefulness(b) - usefulness(a));
  for (const value of values) {
    const wrong = wrongValuesFor(value, rule, random).slice(0, OPTIONS_PER_QUESTION - 1);
    if (wrong.length < OPTIONS_PER_QUESTION - 1) continue;
    const sentence = `${rule.text.slice(0, value.start)}${BLANK}${rule.text.slice(value.end)}`;
    return { prompt: `Fill in the blank: "${sentence}"`, correct: [value.text], wrong };
  }
  return null;
}

function pickTheTrueOnes(trueRules: readonly Rule[], allRules: readonly Rule[], random: Random): QuestionDraft | null {
  if (trueRules.some((rule) => rule.text.length > MAX_STATEMENT_LENGTH)) return null;
  const wrong = falseStatements(trueRules, allRules, random);
  if (wrong.length < OPTIONS_PER_QUESTION - trueRules.length) return null;
  return {
    prompt:
      trueRules.length === CORRECT_IN_MULTIPLE
        ? 'Which two of these match the house rules exactly?'
        : 'Which one of these matches the house rules exactly?',
    correct: trueRules.map((rule) => rule.text),
    wrong,
  };
}

/**
 * Picks the topics so that they give no hint. One true statement stands next to three from different
 * topics. Two true statements about one topic stand next to two false ones about one topic, the same
 * one if the page has enough rules about it.
 */
function falseStatements(trueRules: readonly Rule[], allRules: readonly Rule[], random: Random): string[] {
  const needed = OPTIONS_PER_QUESTION - trueRules.length;
  // A long sentence next to three short ones gives itself away, so take rules of a similar length first.
  const minLength = Math.min(...trueRules.map((rule) => rule.text.length)) / 2;
  const isShort = (rule: Rule): number => Number(rule.text.length < minLength);
  const byTopic = new Map<string, string[]>();
  for (const rule of shuffle(allRules, random).sort((a, b) => isShort(a) - isShort(b))) {
    if (trueRules.some(({ key }) => key === rule.key) || rule.text.length > MAX_STATEMENT_LENGTH) continue;
    const statement = changeOneValue(rule, random);
    if (statement) byTopic.set(rule.section, [...(byTopic.get(rule.section) ?? []), statement]);
  }
  const topics = [...byTopic.values()];
  const own = byTopic.get(trueRules[0]?.section ?? '') ?? [];
  const chosen =
    trueRules.length === 1
      ? topics.map((statements) => statements.slice(0, 1))
      : [own, ...topics].filter((statements) => statements.length >= needed).slice(0, 1);
  const statements = chosen.flat().slice(0, needed);
  return statements.length === needed ? statements : topics.flat().slice(0, needed);
}

/** The rule with one value changed, which makes it false. */
function changeOneValue(rule: Rule, random: Random): string | null {
  for (const value of findValues(rule.text)) {
    if (isLimit(rule.text, value)) continue;
    const [replacement] = wrongValuesFor(value, rule, random);
    if (replacement) return `${rule.text.slice(0, value.start)}${replacement}${rule.text.slice(value.end)}`;
  }
  return null;
}

/**
 * After "taller than 2.0 m" or "until 9:00 PM" a changed number can still be true: a 2.5 m van does
 * not fit either. Such a value is safe in a fill-in-the-blank question, not in a changed statement.
 */
function isLimit(text: string, value: Value): boolean {
  return /\b(?:than|under|over|to|least|most|until|by|before|after|within|past|every)\s$/i.test(text.slice(0, value.start));
}

function wrongValuesFor(value: Value, rule: Rule, random: Random): string[] {
  // Another number of the same rule would be confusing, or even right.
  const inRule = valueTokens(rule.text);
  const isNew = (text: string): boolean => [...valueTokens(text)].some((token) => !inRule.has(token));
  return shuffle(nearbyValues(value).filter(isNew), random);
}

function usefulness(value: Value): number {
  return { money: 4, range: 3, time: 2, number: 1, word: 1 }[value.kind];
}
