import type { HouseRules, Rule } from '../domain/quiz.ts';
import type { CallDetails, ModelChain } from '../llm/chain.ts';
import { ruleNumber } from './check.ts';
import { ANSWER_SYSTEM, AnswerReply, answerMessage } from './prompts.ts';
import type { Notes } from './trace.ts';
import { valueTokens } from './values.ts';
import { topicWords } from './words.ts';

/**
 * The work inside the steps of the answer workflow, as plain functions. Their order is in
 * src/mastra/workflows/answer-question.ts.
 */

/** 'rules_only' = we could not write a safe answer, so we show the rules that come closest. */
export type AnswerOutcome = 'answered' | 'rules_only' | 'not_on_the_page';

export interface Answer {
  /** The question as the model saw it. */
  question: string;
  outcome: AnswerOutcome;
  text: string;
  rules: Rule[];
}

/** What one run needs in every step. It holds the keys of the models, so it never becomes step data. */
export interface AnswerRun {
  runId: string;
  house: HouseRules;
  chain: ModelChain;
  deadline: AbortSignal;
  notes: Notes;
}

const FRONT_DESK = 'Please contact the front desk, and they will be happy to help you.';
const NOT_ON_THE_PAGE = `I am sorry, the house rules do not mention this. ${FRONT_DESK}`;
const CLOSEST_RULES = 'These house rules come closest to your question. For anything else, please contact the front desk, and they will be happy to help you.';
const NOTHING_FOUND = `I am sorry, I could not find an answer in the house rules. ${FRONT_DESK}`;

/**
 * A page has about 35 rules, so the model reads all of them and nothing can be missed. Only a very
 * long page is cut down to the closest rules first. That is why there is no vector database here.
 */
const MAX_RULES_TO_READ = 80;
const MAX_ANSWER_LENGTH = 400;

/** Step 2. The model gets every rule of the page, or the closest ones of a very long page. */
export async function readRules(
  { runId, house, chain, deadline }: AnswerRun,
  question: string,
  onCall: (call: CallDetails) => void,
): Promise<AnswerReply> {
  const { data } = await chain.ask(
    {
      runId,
      purpose: 'answer',
      system: ANSWER_SYSTEM,
      user: answerMessage({ ...house, rules: rulesToRead(house, question) }, question),
      schemaName: 'rule_answer',
      askFor: AnswerReply,
      accept: AnswerReply,
      maxOutputTokens: 900,
      onCall,
    },
    deadline,
  );
  return data;
}

/** Step 3. Null when nothing in the reply is safe to show. */
export function inspectReply(house: HouseRules, question: string, reply: AnswerReply): { answer: Answer | null; problem: string | null } {
  if (reply.rule_ids.length === 0) {
    return { answer: { question, outcome: 'not_on_the_page', text: NOT_ON_THE_PAGE, rules: [] }, problem: null };
  }
  const numbers = new Set(reply.rule_ids.map(ruleNumber));
  const cited = rulesToRead(house, question).filter((rule) => numbers.has(ruleNumber(rule.id)));
  const text = withoutYesOrNo(reply.answer);
  const problem = findAnswerProblem(text, cited);
  if (problem === null) return { answer: { question, outcome: 'answered', text, rules: cited }, problem };
  // The text is not safe to show. The rules it points at are, because they come from the page.
  return { answer: cited.length > 0 ? { question, outcome: 'rules_only', text: CLOSEST_RULES, rules: cited } : null, problem };
}

/** Step 4. Needs no model. */
export function searchRules({ rules }: HouseRules, question: string): Answer {
  const closest = closestRules(rules, question, 3);
  return { question, outcome: 'rules_only', text: closest.length > 0 ? CLOSEST_RULES : NOTHING_FOUND, rules: closest };
}

function rulesToRead({ rules }: HouseRules, question: string): Rule[] {
  return rules.length > MAX_RULES_TO_READ ? closestRules(rules, question, MAX_RULES_TO_READ / 2) : rules;
}

/** Guests write things like "I am at ana@example.com, call +57 300 000 0000". No model needs that. */
export function maskPersonalData(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, '[email]')
    .replace(/(?<![\w$€£])\+?\(?\d(?:[\s().-]*\d){6,}(?!\w)/g, '[number]');
}

/**
 * "Can friends stay until 11 PM?" "Yes, visitors may stay until 9:00 PM." The rule was right and the yes was
 * wrong: a model compares badly. So the answer is what the rule says, and the guest compares. "No pets are
 * allowed" keeps its "no", because there it belongs to the sentence.
 */
function withoutYesOrNo(answer: string): string {
  const text = answer.trim().replace(/^(?:yes\b[\s,.!:;–—-]*|no\s*[,.!:;–—-]+\s*)/i, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function findAnswerProblem(answer: string, cited: readonly Rule[]): string | null {
  if (cited.length === 0) return 'It names rules that do not exist.';
  if (answer === '' || answer.length > MAX_ANSWER_LENGTH) return `It must have 1 to ${MAX_ANSWER_LENGTH} characters.`;
  if (/https?:|www\.|<\/?[a-z!]|\]\(|\*\*|\bR\d{2}\b/i.test(answer)) return 'Links, HTML, Markdown and rule IDs are not allowed.';
  // Also a number from the question is not allowed: "until 11 PM" would sound like a rule.
  const allowed = valueTokens(cited.map((rule) => rule.text).join(' '));
  const invented = [...valueTokens(answer)].filter((token) => !allowed.has(token));
  return invented.length > 0 ? `It uses a number that is not in the rules: ${invented.join(', ')}.` : null;
}

/** Plain word search. Rare words count more, and the name of the section counts too. */
export function closestRules(rules: readonly Rule[], question: string, limit: number): Rule[] {
  const documents = rules.map((rule) => ({ rule, words: topicWords(`${rule.section} ${rule.text}`) }));
  const asked = topicWords(question.replace(/\[(?:email|number)\]/g, ' '));
  const weight = (word: string): number => {
    const matches = documents.filter(({ words }) => words.has(word)).length;
    return matches === 0 ? 0 : Math.log(1 + documents.length / matches);
  };
  return documents
    .map(({ rule, words }) => ({ rule, score: [...asked].reduce((sum, word) => sum + (words.has(word) ? weight(word) : 0), 0) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ rule }) => rule);
}
