import {
  CORRECT_IN_MULTIPLE,
  OPTIONS_PER_QUESTION,
  type QuestionDraft,
  type QuestionKind,
  type Slot,
} from '../domain/quiz.ts';
import { valueTokens } from './values.ts';
import { topicWords } from './words.ts';

/**
 * Step 3 of the agent: checks that need no model. A draft with any problem is rejected.
 * The message goes back to the writer model, so it says what to fix. The reason is for counting.
 */

export type Reason =
  | 'form'
  | 'link'
  | 'invented_number'
  | 'not_grounded'
  | 'double_negative'
  | 'gives_itself_away'
  | 'rule_left_out'
  | 'repeated'
  // The next three come from step 4, the check by another model.
  | 'not_in_rules'
  | 'other_answer'
  | 'other_rule'
  | 'no_reply';

export interface Finding {
  reason: Reason;
  message: string;
}

const MAX_PROMPT_LENGTH = 260;
const MAX_OPTION_LENGTH = 180;
const SAME_QUESTION = 0.85;
/** From here on the correct answer stands out so much that nobody has to know the rules. */
const MUCH_LONGER = 2;

const ASKS_WHAT_TO_AVOID =
  /\b(?:avoid|never|forbidden|prohibited|cannot|(?:must|may|should|can|are|is|do|does)(?: you)? not|not (?:allowed|permitted)|(?:must|should|ca|is|are)n['’]t)\b[^.!?]*\?/i;
const SAYS_NO = /^(?:do not|don['’]t|never|no|not|avoid|you (?:must|may|can|should) ?not|you (?:must|should|ca)n['’]t)\b/i;

export function correctCountFor(kind: QuestionKind): number {
  return kind === 'single' ? 1 : CORRECT_IN_MULTIPLE;
}

export function findProblems(draft: QuestionDraft, slot: Slot, accepted: readonly QuestionDraft[] = []): Finding[] {
  const options = [...draft.correct, ...draft.wrong];
  const texts = [draft.prompt, ...options];
  const findings: Finding[] = [];
  const add = (reason: Reason, message: string): number => findings.push({ reason, message });

  const correctCount = correctCountFor(slot.kind);
  if (draft.correct.length !== correctCount || draft.wrong.length !== OPTIONS_PER_QUESTION - correctCount) {
    add(
      'form',
      `It needs exactly ${correctCount} correct and ${OPTIONS_PER_QUESTION - correctCount} wrong answers, ` +
        `not ${draft.correct.length} and ${draft.wrong.length}.`,
    );
  }
  if (draft.prompt.length < 10 || draft.prompt.length > MAX_PROMPT_LENGTH) {
    add('form', `The question must have 10 to ${MAX_PROMPT_LENGTH} characters.`);
  }
  if (options.some((option) => option.length === 0 || option.length > MAX_OPTION_LENGTH)) {
    add('form', `Every answer must have 1 to ${MAX_OPTION_LENGTH} characters.`);
  }
  if (texts.some((text) => /https?:|www\.|<\/?[a-z!]|\]\(|\*\*/i.test(text))) {
    add('link', 'Links, HTML and Markdown are not allowed.');
  }
  if (texts.some((text) => /\bR\d{2}\b/.test(text))) {
    add('form', 'Rule IDs are internal. A guest must not see them.');
  }
  if (new Set(options.map(normalise)).size !== options.length) {
    add('form', 'Two answers say the same thing.');
  }
  // Options are shuffled later, so an answer cannot point at the others.
  if (options.some((option) => /\b(?:all|none|both|neither) of (?:the above|these|them)\b|\b(?:option|answer)s? [A-D]\b/i.test(option))) {
    add('form', 'An answer must stand alone. Do not refer to the other answers.');
  }
  if (draft.correct.some((answer) => answer.length > 3 && normalise(draft.prompt).includes(normalise(answer)))) {
    add('gives_itself_away', 'The question already contains its correct answer.');
  }
  if (Math.min(...lengths(draft.correct)) > MUCH_LONGER * Math.max(...lengths(draft.wrong))) {
    add('gives_itself_away', 'The correct answer is much longer than every wrong one, so a guest can guess it. Make all answers about equally long.');
  }
  // "What should you avoid?" with the answer "Do not use the elevator" says the opposite of the rule.
  if (ASKS_WHAT_TO_AVOID.test(draft.prompt) && draft.correct.some((answer) => SAYS_NO.test(answer))) {
    add('double_negative', 'The question asks what to avoid, and the correct answer says "not" once more. Ask what to do.');
  }

  if (slot.kind === 'multiple' && leavesOutARule(draft, slot)) {
    add('rule_left_out', 'Both correct answers are about the same rule. The slot has two: state the first in one answer and the second in the other.');
  }

  const ruleText = slot.rules.map((rule) => rule.text).join(' ');
  const ruleWords = topicWords(ruleText);
  const allowed = valueTokens(ruleText);
  for (const answer of draft.correct) {
    // An answer from the rule shares a word or a number with it. General knowledge usually does not.
    if (![...topicWords(answer)].some((word) => ruleWords.has(word))) {
      add('not_grounded', `The correct answer "${answer}" has nothing in common with the rule. Use a key word or the number of the rule.`);
    }
    const invented = [...valueTokens(answer)].filter((token) => !allowed.has(token));
    if (invented.length > 0) {
      add('invented_number', `The correct answer "${answer}" uses a number that is not in the rule: ${invented.join(', ')}.`);
    }
  }

  if (accepted.some((other) => similarity(other.prompt, draft.prompt) >= SAME_QUESTION && sameAnswers(other, draft))) {
    add('repeated', 'This question is already in the quiz.');
  }
  return findings;
}

/**
 * A "choose two" question stands for two rules, and who gets it right is never asked about either of
 * them again. So it has to test both. True when each correct answer shares more words with the same rule.
 */
function leavesOutARule(draft: QuestionDraft, slot: Slot): boolean {
  const [first = new Set(), second = new Set()] = slot.rules.map((rule) => topicWords(rule.text));
  const closerTo = draft.correct.map((answer) => {
    const words = [...topicWords(answer)];
    return Math.sign(words.filter((word) => first.has(word)).length - words.filter((word) => second.has(word)).length);
  });
  return closerTo[0] !== 0 && closerTo.every((side) => side === closerTo[0]);
}

function lengths(texts: readonly string[]): number[] {
  return texts.map((text) => text.length);
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}$€£:]+/gu, ' ').trim();
}

/** Share of words two questions have in common, from 0 to 1. */
function similarity(a: string, b: string): number {
  const wordsA = new Set(normalise(a).split(' '));
  const wordsB = new Set(normalise(b).split(' '));
  const shared = [...wordsA].filter((word) => wordsB.has(word)).length;
  return shared / (wordsA.size + wordsB.size - shared);
}

function sameAnswers(a: QuestionDraft, b: QuestionDraft): boolean {
  const key = (draft: QuestionDraft): string => draft.correct.map(normalise).sort().join('|');
  return key(a) === key(b);
}
